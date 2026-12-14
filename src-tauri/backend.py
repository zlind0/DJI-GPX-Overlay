import hashlib, os, tempfile
import ast, bisect, datetime, json, math, re, shlex, subprocess, sys
import xml.etree.ElementTree as ET
from pathlib import Path

def media_tool(name):
    if sys.platform == 'win32' and (Path(sys.executable).parent / 'python312._pth').exists():
        return str(Path(sys.executable).with_name(name + '.exe'))
    return name


def probe(path):
    if not Path(path).is_file(): raise ValueError("找不到视频："+path)
    info=json.loads(subprocess.check_output([media_tool('ffprobe'),'-v','error','-show_streams','-show_format','-of','json',path]))
    v=next(s for s in info['streams'] if s['codec_type']=='video')
    match=re.search(r'DJI_(\d{14})',Path(path).name)
    start=None
    if match:
        start=datetime.datetime.strptime(match[1]+'+0800','%Y%m%d%H%M%S%z').timestamp()
    elif info['format'].get('tags',{}).get('creation_time'):
        start=datetime.datetime.fromisoformat(info['format']['tags']['creation_time'].replace('Z','+00:00')).timestamp()
    return dict(path=path,codec=v["codec_name"],start=start,duration=float(v.get('duration') or info['format']['duration']),
                w=v['width'],h=v['height'],fps=v['avg_frame_rate'],
                audio=any(s['codec_type']=='audio' for s in info['streams']))

MAX_GAP = 15 * 60
SPEED_WINDOW = 60


def track(path,clips):
    pts=[]
    segment=0
    for _,e in ET.iterparse(path):
        tag=e.tag.split('}')[-1]
        if tag=='trkseg': segment+=1
        if tag!='trkpt': continue
        stamp=e.findtext('{*}time')
        if stamp:
            t=datetime.datetime.fromisoformat(stamp.replace('Z','+00:00')).timestamp()
            pts.append([t,float(e.get('lon')),float(e.get('lat')),float(e.findtext('.//{*}speed','-1')),segment])
        e.clear()
    pts.sort()
    times=[p[0] for p in pts]
    chosen=set()
    for c in clips:
        if c['start'] is None: continue
        a=bisect.bisect_left(times,c['start']-MAX_GAP-SPEED_WINDOW)
        b=bisect.bisect_right(times,c['start']+c['duration']+MAX_GAP)
        chosen.update(range(a,b))
    return [pts[i] for i in sorted(chosen)]

PROVINCES = dict(zip(
    "beijing tianjin hebei shanxi neimenggu liaoning jilin heilongjiang shanghai jiangsu zhejiang anhui fujian jiangxi shandong henan hubei hunan guangdong guangxi hainan chongqing sichuan guizhou yunnan xizang shaanxi gansu qinghai ningxia xinjiang".split(),
    "京津冀晋蒙辽吉黑沪苏浙皖闽赣鲁豫鄂湘粤桂琼渝川贵云藏陕甘青宁新"))
PROVINCES.update({"inner-mongolia":"蒙", "tibet":"藏"})


def province(path):
    stem = Path(path).name.lower()
    return next((short for key,short in PROVINCES.items()
                 if re.match(re.escape(key)+r"[-_.]",stem) or short in stem), "")


def cli_features(path, bounds):
    with tempfile.TemporaryDirectory() as d:
        for box in bounds:
            bbox=','.join(map(str,box))
            part=d+'/part.osm.pbf'
            subprocess.run(['osmium','extract','-O','-b',bbox,path,'-o',part],check=True)
            lines=subprocess.check_output(['osmium','export','-a','way_nodes','--geometry-types=point,linestring','-f','geojsonseq',part])
            for line in lines.split(b'\n'):
                if not line: continue
                f=json.loads(line.lstrip(b'\x1e'))
                props=f['properties']
                ids=None if f['geometry']['type']=='Point' else props['@way_nodes']
                yield props,f['geometry']['coordinates'],ids


def pbf_features(path, bounds):
    import osmium
    # Index the padded boxes once. Scan each province only once, retaining
    # complete ways with at least one node inside the selected corridor.
    grid={}
    for box in bounds:
        x,y,X,Y=box
        for i in range(math.floor(x*2),math.floor(X*2)+1):
            for j in range(math.floor(y*2),math.floor(Y*2)+1):
                grid.setdefault((i,j),[]).append(box)

    def inside(lon,lat):
        for x,y,X,Y in grid.get((math.floor(lon*2),math.floor(lat*2)),()):
            if x<=lon<=X and y<=lat<=Y:
                return True
        return False

    # libosmium on Windows opens narrow filenames. Let Python open Unicode
    # paths and keep the mapping alive until the reader is finished.
    if not str(path).isascii():
        import mmap
        with open(path,'rb') as f:
            mapping=mmap.mmap(f.fileno(),0,access=mmap.ACCESS_READ)
        path=osmium.io.FileBuffer(mapping,Path(path).suffix.lstrip('.'))
    source=osmium.FileProcessor(path, osmium.osm.NODE | osmium.osm.WAY)
    for obj in source.with_locations().with_filter(osmium.filter.KeyFilter('highway','place')):
        if obj.is_node():
            if 'place' in obj.tags and inside(obj.lon,obj.lat):
                yield dict(obj.tags),[obj.lon,obj.lat],None
        elif 'highway' in obj.tags and len(obj.nodes)>=2:
            if not any(n.location.valid() and inside(n.lon,n.lat) for n in obj.nodes):
                continue
            if all(n.location.valid() for n in obj.nodes):
                yield dict(obj.tags),[[n.lon,n.lat] for n in obj.nodes],[n.ref for n in obj.nodes]


def map_data(files,pts,cache=None):
    if not pts or not files: return [], []
    # Group nearby samples to avoid extracting a country-wide bounding box.
    boxes={}
    for _,x,y,*_ in pts:
        box=boxes.setdefault((math.floor(x*2),math.floor(y*2)),[x,y,x,y])
        box[:]=min(x,box[0]),min(y,box[1]),max(x,box[2]),max(y,box[3])
    # Cover the corridor across tile boundaries even when intermediate
    # fixes are absent. Do not include unrelated trips separated by long gaps.
    for a,b in zip(pts,pts[1:]):
        dt=b[0]-a[0]
        if not 0 < dt <= MAX_GAP: continue
        dx,dy=b[1]-a[1],b[2]-a[2]
        if max(abs(dx),abs(dy)) > 1: continue
        count=math.ceil(max(abs(dx),abs(dy))/.04)
        for i in range(1,count):
            x,y=a[1]+dx*i/count,a[2]+dy*i/count
            box=boxes.setdefault((math.floor(x*2),math.floor(y*2)),[x,y,x,y])
            box[:]=min(x,box[0]),min(y,box[1]),max(x,box[2]),max(y,box[3])
    if cache:
        key=[(path,os.stat(path).st_mtime_ns,os.stat(path).st_size) for path in files]
        digest=hashlib.sha256(repr((3,key,boxes)).encode()).hexdigest()
        target=Path(cache)/(digest+'.json')
        if target.exists(): return json.loads(target.read_bytes())
    result=[]
    places={}
    bounds=[]
    for x,y,X,Y in boxes.values():
        pad = .065/max(.1, math.cos(math.radians(max(abs(y),abs(Y)))))
        bounds.append((x-pad,y-.06,X+pad,Y+.06))
    reader = pbf_features if sys.platform == 'win32' else cli_features
    for path in files:
        region=province(path)
        for p,coords,ids in reader(path,bounds):
            if ids is None:
                lon,lat=coords
                place=p.get('place')
                label=p.get('name:zh-Hans') or p.get('name:zh') or p.get('name')
                if label and place in ('city','town','county','village','hamlet','suburb','neighbourhood'):
                    places[lon,lat,label]=[place,label,lon,lat]
                continue
            kind=p.get('highway','')
            if kind.split('_')[0] not in 'motorway trunk primary secondary tertiary residential service unclassified living road'.split(): continue
            name=' '.join(filter(None,[p.get('ref'),p.get('name:zh') or p.get('name')]))
            default = 'yes' if kind=='motorway' or p.get('junction')=='roundabout' else 'no'
            one = p.get('oneway', default)
            direction = -1 if one=='-1' else int(one in ('yes','true','1'))
            access = next((p[k] for k in ('motorcar','motor_vehicle','vehicle','access') if k in p), '')
            if access in ('private','no'):
                direction = None
            result.append([kind,name,coords,ids,direction,p.get('ref',''),region])
    result=[result,list(places.values())]
    if cache:
        target.parent.mkdir(parents=True,exist_ok=True)
        with tempfile.NamedTemporaryFile(mode='w',dir=target.parent,delete=False) as f:
            json.dump(result,f)
        os.replace(f.name,target)
    return result


def match_route(points, ways):
    """Viterbi over directed edge projections, with bounded road distances."""
    import heapq
    from collections import defaultdict
    if not points or not ways:
        return points

    scale = 111195 * math.cos(math.radians(points[0][2]))
    def distance(a, b):
        return math.hypot((a[0]-b[0])*scale, (a[1]-b[1])*111195)

    nodes, graph, cells = {}, defaultdict(dict), defaultdict(set)
    for kind, name, coords, ids, direction, *_ in ways:
        if direction is None:
            continue
        nodes.update(zip(ids, coords))
        for a, b in zip(ids, ids[1:]):
            x, y = nodes[a]
            X, Y = nodes[b]
            length = distance(nodes[a], nodes[b])
            if length < .01:
                continue
            if direction >= 0:
                graph[a][b] = length, name
            if direction <= 0:
                graph[b][a] = length, name
            for i in range(math.floor(min(x,X)*500), math.floor(max(x,X)*500)+1):
                for j in range(math.floor(min(y,Y)*500), math.floor(max(y,Y)*500)+1):
                    cells[i,j].add((a,b))

    def candidates(p):
        x, y = p[1:3]
        i, j = math.floor(x*500), math.floor(y*500)
        edges = set().union(*(cells.get((a,b), ()) for a in range(i-1,i+2)
                              for b in range(j-1,j+2)))
        hits = []
        for a, b in edges:
            ax, ay = nodes[a]
            dx, dy = nodes[b][0]-ax, nodes[b][1]-ay
            length = distance(nodes[a], nodes[b])
            f = ((x-ax)*dx*scale**2 + (y-ay)*dy*111195**2)/length**2
            f = min(1, max(0, f))
            pos = (ax+dx*f, ay+dy*f)
            error = distance(pos, (x,y))
            if error <= 85:
                for u,v,r in ((a,b,f),(b,a,1-f)):
                    if v in graph[u]:
                        hits.append((error,u,v,r*length,pos))
        return sorted(hits)[:10]

    def paths(start, targets, limit):
        # Dijkstra from the projected start to all candidate entry nodes.
        _, a, b, s, origin = start
        length, name = graph[a][b]
        costs = {b: length-s}
        queue = [(length-s,b)]
        parent = {}
        need = {hit[1] for hit in targets}
        while need and queue:
            d,u = heapq.heappop(queue)
            if d > limit:
                break
            if d != costs[u]:
                continue
            need.discard(u)
            for v, (w, _) in graph[u].items():
                if d+w < costs.get(v, math.inf):
                    costs[v], parent[v] = d+w, u
                    heapq.heappush(queue, (d+w,v))
        for hit in targets:
            _, u,v,r,end = hit
            if a == u and b == v and 0 <= r-s <= limit:
                yield hit, r-s, [(origin,name),(end,name)]
            elif costs.get(u, math.inf)+r <= limit:
                tail = [(end,graph[u][v][1]), (nodes[u],graph[u][v][1])]
                cursor = u
                while cursor != b:
                    prev = parent[cursor]
                    tail.append((nodes[prev],graph[prev][cursor][1]))
                    cursor = prev
                yield hit, costs[u]+r, [(origin,name)] + tail[::-1]

    result = []
    def emit(states, segment):
        if not states:
            return
        chain = []
        state = min(states.values(), key=lambda s:s[0])
        while state:
            chain.append(state)
            state = state[3]
        chain.reverse()
        for left, right in zip(chain,chain[1:]):
            _, p, _, _ = left
            _, q, (length,path,estimated), _ = right
            dt = q[0]-p[0]
            v0,v1 = [v if v >= 0 else length/dt for v in (p[3],q[3])]
            if estimated: v0=v1=length/dt
            walked = 0
            for (xy,title),(other,_) in zip(path,path[1:]):
                step = distance(xy,other)
                if step > .001 or (length <= .001 and walked == 0):
                    f = walked/length if length else 0
                    result.append([p[0]+f*dt,*xy,v0+(v1-v0)*f,segment,title,estimated,length/dt])
                walked += step
                if length <= .001:
                    break
        _, p, route, _ = chain[-1]
        if route:
            length,path,_ = route
            speed = p[3] if p[3]>=0 else length/(p[0]-chain[-2][1][0])
            result.append([p[0],*path[-1][0],speed,segment,path[-1][1]])
        else:
            result.append([*p[:4],segment,None])

    def recent_speed(state):
        # Integrate exactly the available part of the previous minute.
        # Missing GPX speeds use distance along the chosen path, not a chord.
        remaining = SPEED_WINDOW
        distance_sum = 0
        fallback = state[1][3]
        while state[3] and remaining > 0:
            _, end, (length, _, estimated), prior = state
            start = prior[1]
            dt = end[0]-start[0]
            used = min(remaining,dt)
            speed = length/dt
            if not estimated and min(start[3],end[3]) >= 0:
                speed = end[3]+(start[3]-end[3])*used/(2*dt)
            distance_sum += used*speed
            remaining -= used
            state = prior
        if remaining == SPEED_WINDOW:
            return fallback if fallback >= 0 else None
        return distance_sum/(SPEED_WINDOW-remaining)

    def connect(states,point,hits,skipped=False):
        updated = {}
        prev = next(iter(states.values()))[1]
        dt = point[0]-prev[0]
        if not 0 < dt <= MAX_GAP:
            return updated
        gap = skipped or prev[4]!=point[4] or dt>120
        chord = distance(prev[1:3],point[1:3])
        for start,state in states.items():
            if gap:
                baseline = recent_speed(state)
                if baseline is None: continue
                limit = 2*baseline*dt + 1e-6
            else:
                limit = min(dt*55+65, chord*3+350)
            if chord > limit+170: continue
            for hit,length,path in paths(start,hits,limit):
                score = state[0]+(hit[0]/16)**2+abs(length-chord)/45
                if hit not in updated or score < updated[hit][0]:
                    updated[hit] = score,point,(length,path,gap),state
        return updated

    states = {}
    segment = 0
    last = -1
    previous = {}
    for i,point in enumerate(points):
        hits = candidates(point)
        if not hits:
            # Let the next usable fix reconnect across a GPS outlier.
            continue
        updated = connect(states,point,hits,i!=last+1) if states else {}
        # Never discard either endpoint of a rejected long gap just to
        # satisfy the speed test using an earlier, faster sample.
        ordinary = (states and i==last+1 and point[4]==points[last][4]
                    and 0 < point[0]-points[last][0] <= 120)
        if not updated and ordinary and previous:
            # A noisy fix can snap to a disconnected frontage road.
            updated = connect(previous,point,hits,True)
            if updated: states=previous
        if not updated and ordinary and i+1<len(points):
            following = candidates(points[i+1])
            if following and connect(states,points[i+1],following,True):
                continue
        if not updated:
            emit(states,segment)
            segment += 1
            states = {}
            updated = {h:((h[0]/16)**2,point,None,None) for h in hits}
        previous,states,last = states,updated,i
    emit(states,segment)
    return result or points

def formula(expr):
    tree=ast.parse(expr,mode='eval')
    funcs=dict(min=min,max=max,abs=abs,round=round,sqrt=math.sqrt)
    for node in ast.walk(tree):
        if type(node) not in (ast.Expression,ast.BinOp,ast.UnaryOp,ast.USub,ast.UAdd,ast.Add,ast.Sub,ast.Mult,ast.Div,ast.Name,ast.Load,ast.Constant,ast.Call):
            raise ValueError('不支持的车速表达式')
        if isinstance(node,ast.Constant) and type(node.value) not in (int,float): raise ValueError(expr)
        if isinstance(node,ast.Call) and (not isinstance(node.func,ast.Name) or node.func.id not in funcs): raise ValueError(expr)
    code=compile(tree,'speed','eval')
    return [round(min(999,max(0,float(eval(code,{'__builtins__':{}},dict(funcs,v=i/10))))),3) for i in range(4001)]

# FFmpeg names are candidates only. A listed hardware wrapper can still fail
# to create a session on the current GPU or at the requested frame size.
def encoder_catalog():
    yield from [
        ("软件","H.264","libx264"),
        ("软件","H.265","libx265"),
        ("软件","AV1","libsvtav1"),
        ("软件","AV1","libaom-av1"),
        ("软件","AV1","librav1e"),
    ]
    for family,suffix in [("NVIDIA NVENC","nvenc"),("Intel QSV","qsv"),
                          ("AMD AMF","amf"),("Apple VideoToolbox","videotoolbox")]:
        for label,prefix in [("H.264","h264"),("H.265","hevc"),("AV1","av1")]:
            yield family,label,prefix+"_"+suffix


def installed_encoders():
    listing = subprocess.check_output(
        [media_tool('ffmpeg'),'-hide_banner','-encoders'], text=True, errors='replace')
    return set(re.findall(r'^\s*V\S{5}\s+(\S+)',listing,re.M))


def encoder_pixels(codec, opts):
    # AMF can negotiate ARGB from the transparent overlay and encode blue
    # frames. Use the same YUV input for capability checks and real exports.
    if not codec.endswith('_amf'):
        return []
    choices = [v for k,v in zip(opts[::2],opts[1::2]) if k=='-pix_fmt']
    if any(v not in ('nv12','yuv420p','p010le') for v in choices):
        raise ValueError('AMD AMF 请使用 NV12、yuv420p 或 p010le，避免 RGB 输入偏色')
    return [] if choices else ['-pix_fmt','nv12']


def trial_encoder(codec, w, h, fps, pixels, crf=False):
    # RDP connect/disconnect can reorder DXGI adapters. Probe in the current
    # session and return the exact device options that produced a frame.
    amf = sys.platform == 'win32' and codec.endswith('_amf')
    devices = [['-init_hw_device', f'd3d11va=road:{i}'] for i in range(8)] if amf else []
    devices.append([])  # Also support builds without Direct3D device selection.
    for device in devices:
        cmd=[media_tool('ffmpeg'), '-nostdin', '-hide_banner', '-v', 'error', *device,
             '-f', 'lavfi', '-i', f'color=black:size={int(w)}x{int(h)}:rate={fps}',
             '-frames:v', '1', '-an', '-c:v', codec, *pixels]
        cmd += ['-crf','28'] if crf else ['-b:v','12M']
        if codec.endswith('_videotoolbox'):
            cmd += ['-allow_sw','0']
        try:
            if subprocess.run(cmd+['-f','null','-'],capture_output=True,timeout=12).returncode == 0:
                return device
        except subprocess.TimeoutExpired:
            continue
    return None


def encoders(w,h,fps):
    installed = installed_encoders()
    result=[]
    for family,format_name,codec in encoder_catalog():
        if codec not in installed:
            continue
        crf=family=="软件" and codec!="librav1e"
        if trial_encoder(codec,w,h,fps,encoder_pixels(codec, []),crf) is not None:
            result.append(dict(family=family,format=format_name,codec=codec,crf=crf))
    return result


def encode(parts,out,codec,mode,value,extra,hz):
    if Path(out).exists(): raise ValueError("文件已存在，请使用新文件名")
    if mode not in ("crf","b:v"): raise ValueError(mode)
    if mode=='crf' and codec not in ('libx264','libx265','libsvtav1','libaom-av1'):
        raise ValueError('此编码器请使用码率模式')
    args=[media_tool('ffmpeg'),'-loglevel','error','-n']
    first=parts[0]
    filters=[]
    inputs=''
    for i,c in enumerate(parts):
        duration=str(c['length'])
        args+=['-ss',str(c['offset']),'-t',duration,'-i',c['path']]
        size=f"{first['w']}:{first['h']}"
        filters.append(f"[{i}:v]scale={size}:force_original_aspect_ratio=decrease,pad={size}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={first['fps']},setpts=PTS-STARTPTS[v{i}]")
        audio=f'[{i}:a]aresample=48000,aformat=channel_layouts=stereo,apad' if c['audio'] else 'anullsrc=r=48000:cl=stereo'
        filters.append(f'{audio},atrim=duration={duration},asetpts=PTS-STARTPTS[a{i}]')
        inputs+=f'[v{i}][a{i}]'
    args+=['-f','image2pipe','-framerate',str(hz),'-vcodec','png','-i','pipe:0']
    filters.append(f'{inputs}concat=n={len(parts)}:v=1:a=1[video][sound]')
    filters.append(f"[{len(parts)}:v]scale={first['w']}:-2[hud]")
    filters.append('[video][hud]overlay=0:H-h:repeatlast=1[v]')
    opts=shlex.split(extra)
    # Only allow encoder/muxer option pairs, never extra inputs or outputs.
    if len(opts)%2 or any(k not in ('-preset','-tune','-pix_fmt','-profile:v','-level:v','-g','-bf','-threads','-movflags','-maxrate','-bufsize','-b:a','-tag:v','-x264-params','-x265-params','-q:v','-allow_sw','-realtime','-r') for k in opts[::2]):
        raise ValueError('附加参数应为支持的编码选项和值，如 -preset fast -movflags +faststart')
    opts+=encoder_pixels(codec, opts)
    if sys.platform=='win32' and codec.endswith('_amf'):
        fmt = dict(zip(opts[::2],opts[1::2]))['-pix_fmt']
        device = trial_encoder(codec, first['w'], first['h'], first['fps'], ['-pix_fmt',fmt])
        if device is None:
            raise RuntimeError(f'当前没有可用的 AMD {codec} 编码设备，请检查显卡或减少并行任务')
        args[1:1] = device
    if codec=='libaom-av1' and mode=='crf': opts+=['-b:v','0']
    if codec.startswith('hevc') or codec=='libx265':
        if '-tag:v' not in opts and Path(out).suffix.lower() in ('.mov','.mp4','.m4v'):
            opts+=['-tag:v','hvc1']
    opts+=['-metadata','description=Map data © OpenStreetMap contributors https://www.openstreetmap.org/copyright']
    return args+['-filter_complex',';'.join(filters),'-map','[v]','-map','[sound]','-c:a','aac','-c:v',codec,'-'+mode,value]+opts+[out]

if __name__=='__main__':
    op,data=json.load(sys.stdin)
    if op=='load':
        pts=track(data['gpx'],data['clips']) if data['gpx'] else []
        ways,places=map_data(data['files'],pts,data.get('cache'))
        result=[match_route(pts,ways),[w[:3]+w[5:] for w in ways],len(pts),places,[p[0] for p in pts]]
    else: result={'encoders':encoders,'probe':probe,'formula':formula,'encode':encode}[op](**data)
    print(json.dumps(result,ensure_ascii=False,allow_nan=False))
