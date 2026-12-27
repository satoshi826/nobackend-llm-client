# The choices of menu sockets: of a node, of a Menu Switch whose items change, of a group and of a modifier
import bpy
out=[]
def tried(run):
    try: out.append(repr(run()))
    except Exception as e: out.append(f"{type(e).__name__}: {str(e).strip()}")
def put(s, v):
    s.default_value = v
    return s.default_value
g=bpy.data.node_groups.new('T','GeometryNodeTree')
r=g.nodes.new('GeometryNodeResampleCurve'); s=r.inputs['Mode']
tried(lambda: s.default_value); tried(lambda: put(s,'Length')); tried(lambda: put(s,'LENGTH')); tried(lambda: put(s,3)); tried(lambda: s.default_value)
m=g.nodes.new('GeometryNodeMenuSwitch'); m.enum_items.new('C')
tried(lambda: m.inputs['Menu'].default_value); tried(lambda: put(m.inputs['Menu'],'C'))
m.enum_items['C'].name='D'; tried(lambda: m.inputs['Menu'].default_value)
m.enum_items.remove(m.enum_items['D']); tried(lambda: m.inputs['Menu'].default_value)
f=g.interface.new_socket('Pick',in_out='INPUT',socket_type='NodeSocketMenu')
tried(lambda: f.default_value); tried(lambda: put(f,'A'))
i=g.nodes.new('NodeGroupInput'); g.links.new(i.outputs['Pick'],m.inputs['Menu'])
tried(lambda: f.default_value); tried(lambda: put(f,'B')); tried(lambda: put(f,'Z'))
h=bpy.data.node_groups.new('H','GeometryNodeTree'); n=h.nodes.new('GeometryNodeGroup'); n.node_tree=g
tried(lambda: n.inputs['Pick'].default_value); tried(lambda: put(n.inputs['Pick'],'A'))
bpy.ops.mesh.primitive_cube_add(); o=bpy.context.object; mod=o.modifiers.new('N','NODES'); mod.node_group=g
v=getattr(mod.properties.inputs,f.identifier); tried(lambda: v.value)
def pv(x):
    v.value=x
    return v.value
tried(lambda: pv('A')); tried(lambda: pv('Q'))
o["said"] = "\n".join(out)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-308.glb", export_extras=True)
