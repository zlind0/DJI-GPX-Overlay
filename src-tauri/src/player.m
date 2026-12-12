#import <AVFoundation/AVFoundation.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

// One native playback surface per editor window. The transparent web view
// above it keeps the HUD and controls in the same coordinate space.
@interface RoadPlayer : NSObject
@property(nonatomic, weak) WKWebView *web;
@property(nonatomic, strong) NSView *surface;
@property(nonatomic, strong) AVPlayer *player;
@property(nonatomic, strong) NSTimer *clock;
@property(nonatomic, copy) NSString *path;
@property(nonatomic) NSInteger version;
@property(nonatomic) BOOL seeking;
@property(nonatomic) BOOL playing;
@property(nonatomic) double end;
@end

@implementation RoadPlayer
- (instancetype)initWithWeb:(WKWebView *)web {
    if ((self = [super init])) {
        _web = web;
        web.window.backgroundColor = [NSColor colorWithSRGBRed:0.063 green:0.078 blue:0.106 alpha:1];
        _player = [AVPlayer new];
        _player.actionAtItemEnd = AVPlayerActionAtItemEndPause;
        _surface = [[NSView alloc] initWithFrame:NSZeroRect];
        _surface.layer = [AVPlayerLayer playerLayerWithPlayer:_player];
        _surface.wantsLayer = YES;
        [web setValue:@NO forKey:@"drawsBackground"];
        [web.superview addSubview:_surface positioned:NSWindowBelow relativeTo:web];
        [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(ended:)
            name:AVPlayerItemDidPlayToEndTimeNotification object:nil];
    }
    return self;
}

- (void)dealloc {
    [_clock invalidate];
    [_player pause];
    [_surface removeFromSuperview];
}

- (void)send:(NSString *)state seconds:(double)t error:(NSString *)error {
    NSArray *args = @[@(self.version),state,@(isfinite(t) ? t : 0),error ?: @""];
    NSData *data = [NSJSONSerialization dataWithJSONObject:args options:0 error:nil];
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    [self.web evaluateJavaScript:[NSString stringWithFormat:@"window.playerState(...%@)",json]
               completionHandler:nil];
}

- (void)stop {
    [self.clock invalidate];
    self.clock = nil;
    self.playing = NO;
    [self.player pause];
}

- (void)ended:(NSNotification *)note {
    if (note.object != self.player.currentItem || self.seeking || !self.playing) return;
    [self stop];
    [self send:@"ended" seconds:self.end error:nil];
}

- (void)tick {
    AVPlayerItem *item = self.player.currentItem;
    if (item.status == AVPlayerItemStatusFailed || self.player.status == AVPlayerStatusFailed) {
        [self stop];
        [self send:@"error" seconds:0 error:(item.error ?: self.player.error).localizedDescription];
        return;
    }
    if (self.seeking || ![(AVPlayerLayer *)self.surface.layer isReadyForDisplay]) return;
    double t = CMTimeGetSeconds(self.player.currentTime);
    if (!isfinite(t)) return;
    if (self.playing && t >= self.end) {
        [self stop];
        [self send:@"ended" seconds:self.end error:nil];
    } else {
        [self send:@"frame" seconds:t error:nil];
        if (!self.playing) [self stop];
    }
}

- (void)apply:(NSDictionary *)request {
    NSArray *rect = request[@"rect"];
    if (rect) {
        WKWebView *web = self.web;
        CGFloat scale = web.bounds.size.width / MAX(1, [rect[4] doubleValue]);
        NSRect r = NSMakeRect([rect[0] doubleValue]*scale,[rect[1] doubleValue]*scale,
                              [rect[2] doubleValue]*scale,[rect[3] doubleValue]*scale);
        if (!web.flipped) r.origin.y = NSHeight(web.bounds) - NSMaxY(r);
        self.surface.frame = [web convertRect:r toView:web.superview];
    }
    if (!request[@"version"]) return;
    NSInteger version = [request[@"version"] integerValue];
    if (version < self.version) return;
    self.version = version;
    [self stop];
    NSString *path = request[@"path"];
    if (!path.length) {
        [self.player replaceCurrentItemWithPlayerItem:nil];
        self.path = nil;
        return;
    }
    if (![path isEqualToString:self.path]) {
        self.path = path;
        NSURL *url = [NSURL fileURLWithPath:path];
        [self.player replaceCurrentItemWithPlayerItem:[AVPlayerItem playerItemWithURL:url]];
    }
    self.end = [request[@"end"] doubleValue];
    self.player.currentItem.forwardPlaybackEndTime = CMTimeMakeWithSeconds(self.end,60000);
    self.playing = [request[@"play"] boolValue];
    self.seeking = YES;
    __weak RoadPlayer *weakSelf = self;
    self.clock = [NSTimer scheduledTimerWithTimeInterval:1.0/30 repeats:YES
        block:^(NSTimer *__unused timer){ [weakSelf tick]; }];
    CMTime target = CMTimeMakeWithSeconds([request[@"seconds"] doubleValue],60000);
    [self.player seekToTime:target toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero
        completionHandler:^(BOOL finished) {
            dispatch_async(dispatch_get_main_queue(), ^{
                RoadPlayer *owner = weakSelf;
                if (!owner || version != owner.version) return;
                owner.seeking = NO;
                if (!finished) {
                    [owner stop];
                    [owner send:@"error" seconds:0 error:@"无法定位到所选时间，请检查原片连接"];
                    return;
                }
                if (owner.playing) [owner.player play];
            });
        }];
}
@end

void road_player(void *ptr, const char *message) {
    static char key;
    WKWebView *web = (__bridge WKWebView *)ptr;
    RoadPlayer *player = objc_getAssociatedObject(web, &key);
    if (!player) {
        player = [[RoadPlayer alloc] initWithWeb:web];
        objc_setAssociatedObject(web,&key,player,OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    NSData *data = [NSData dataWithBytes:message length:strlen(message)];
    [player apply:[NSJSONSerialization JSONObjectWithData:data options:0 error:nil]];
}
