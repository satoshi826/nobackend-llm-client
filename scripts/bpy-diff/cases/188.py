# Instances made real, with and without what they hang on, and a collection placed by the operator
import bpy

for i, options in enumerate([{}, {"use_base_parent": True}, {"use_hierarchy": True}, {"use_base_parent": True, "use_hierarchy": True}]):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    root = bpy.context.scene.collection
    kit = bpy.data.collections.new("Kit")
    root.children.link(kit)
    bpy.ops.mesh.primitive_cube_add(size=0.5, location=(1, 0, 0), rotation=(0, 0, 0.3))
    base = bpy.context.object
    bpy.ops.mesh.primitive_cone_add(radius1=0.3, depth=1, location=(0.5, 0, 1))
    top = bpy.context.object
    top.parent = base
    top.matrix_parent_inverse = base.matrix_world.inverted()
    for obj in (base, top):
        root.objects.unlink(obj)
        kit.objects.link(obj)
    kit.instance_offset = (0, 0.2, 0.5)
    pair = bpy.data.collections.new("Pair")
    root.children.link(pair)
    bpy.context.view_layer.active_layer_collection = bpy.context.view_layer.layer_collection.children["Pair"]
    bpy.ops.object.collection_instance_add(collection="Kit", location=(0, 3, 0), rotation=(0, 0, 1))
    bpy.context.view_layer.active_layer_collection = bpy.context.view_layer.layer_collection
    bpy.ops.object.collection_instance_add(collection="Pair", location=(5, 0, 0))
    outer = bpy.context.object
    outer.scale = (2, 2, 2)
    bpy.ops.object.duplicates_make_real(**options)

    bpy.ops.mesh.primitive_plane_add(location=(0, 8, 0))
    plane = bpy.context.object
    bpy.ops.mesh.primitive_cube_add(size=0.2, location=(0, 0, 0.1))
    bpy.context.object.parent = plane
    plane.instance_type = "VERTS"
    bpy.ops.object.select_all(action="DESELECT")
    plane.select_set(True)
    bpy.context.view_layer.objects.active = plane
    bpy.ops.object.duplicates_make_real(**options)
    bpy.ops.export_scene.gltf(filepath=f"/tmp/bpy-diff-188-{i}.glb")
