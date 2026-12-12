import sys
sys.path.insert(0, 'src-tauri')
from backend import match_route

def way(coords, ids, direction=0):
    return ['primary', 'Test', coords, ids, direction]

p = [[0,0,0,-1,0], [30,.004,0,-1,0]]
bend = way([[0,0],[.002,.002],[.004,0]], [10,11,12], 1)
r = match_route(p, [bend])
assert len(r)==3 and r[1][1:3]==[.002,.002]
assert abs(r[1][0]-15)<.01 and 20<r[1][3]<22
assert r[0][5]=='Test'
reverse = [[0,.004,0,-1,0], [30,0,0,-1,0]]
r = match_route(reverse, [bend])
assert r[0][4]!=r[-1][4]
# Different OSM nodes at identical coordinates must not connect.
overpass = [way([[0,0],[.002,.002]], [1,2]),way([[.002,.002],[.004,0]], [3,4])]
r = match_route(p,overpass)
assert r[0][4]!=r[-1][4]
overpass[1][3][0]=2
r = match_route(p,overpass)
assert r[0][4]==r[-1][4]
# A 15 minute gap at exactly twice the prior 60-second mean is valid.
# Endpoints of a straight segment exercise the direct-edge shortcut.
def trip(seconds, metres, start_speed=8, end_speed=12):
    x = metres / 111195
    highway = way([[-.006,0],[0,0],[x,0]], [1,2,3], 1)
    samples = [[-60,-.006,0,start_speed,0], [0,0,0,end_speed,0], [seconds,x,0,-1,1]]
    return match_route(samples,[highway])

r=trip(900,18000)
assert r[0][4]==r[-1][4] and r[1][6] and abs(r[1][7]-20)<1e-6
for r in [trip(901,18000),trip(900,18001),trip(600,12001),trip(100,2001)]:
    assert r[0][4]!=r[-1][4]
assert trip(600,11000)[1][6]
assert trip(600,11000,-1,-1)[1][6]
# The chord would pass at 2 m/s but the bent road requires a higher speed.
p[0][3]=1
p[1][0]=250
r=match_route(p,[bend])
assert r[0][4]!=r[-1][4]
p[0][3]=2
r=match_route(p,[bend])
assert r[0][4]==r[-1][4] and r[0][6]
# Outlier with no nearby road should not interrupt the route.
r=match_route([p[0],[100,.1,.1,-1,0],p[1]],[bend])
assert r[0][4]==r[-1][4] and r[0][6]
print('Road geometry, direction, junctions, outliers and gap thresholds OK')
