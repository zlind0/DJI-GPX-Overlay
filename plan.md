现在要做一个行车记录加HUD的工具。
现在已经把很多数据集给你了：有一段测试用的行车记录视频；两个pbf，是大致已经完全覆盖了这段行车区间的osm；还有一段DJI的视频，显示了精确的视频录制时间。

你现在需要制作一个工具，可以通过读取这些信息，在视频上覆盖：【当前行车的地图】（左下角）、【车速（我可以手工设定车速显示处理函数，显示形式为一个车速盘，有指针和数字）】（右下角）、【当前行驶的道路、当前路线途径城市（像地铁图一样由我提前设定的站点连接而成）】（下方一横条）。

软件本身要支持打开/保存工程文件，每个工程文件包含若干视频、一个gpx路径。pbf文件是所有工程共享的。每个工程文件可以自由裁剪、拼接视频。最终可以导出，导出的时候要能选编码器、码率或crf、自定义ffmpeg参数。也可以选择一段导出。

软件本身能按时间线拖动、预览。App主要是用tauri来写。

参考项目：Ektie/react-video-timeline-editor；KozielGPC/video-editor-app；nathanbabcock/ffmpeg-sidecar；systemed/tilemaker；或者，前端用 MapLibre GL JS 配合 Protomaps 的 pmtiles 协议直接加载本地文件；giangndm/fast-pbf-query-server 或 open-geocode-rs/open-geocode；尽可能使用现有的项目而不是自己造轮子。

可以多问我一些问题，这样更贴合我的需求。