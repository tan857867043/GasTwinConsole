import os
import struct
import zlib

ROOT = r'E:/PY/管道建模工具/.test_assets'


def png(path, rgb, w=4, h=4):
    raw = b''.join(b'\x00' + bytes(rgb) * w for _ in range(h))

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    ihdr = struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n')
        f.write(chunk(b'IHDR', ihdr))
        f.write(chunk(b'IDAT', zlib.compress(raw, 9)))
        f.write(chunk(b'IEND', b''))


FBX = '''; FBX 7.3.0 project file
FBXHeaderExtension:  {
    FBXHeaderVersion: 1003
    FBXVersion: 7300
    Creator: "texture-probe"
}
GlobalSettings:  {
    Version: 1000
    Properties70:  {
        P: "UnitScaleFactor", "double", "Number", "", 1
    }
}
Objects:  {
    Geometry: 1, "Geometry::Quad", "Mesh" {
        Vertices: *12 {
            a: -1,-1,0,1,-1,0,1,1,0,-1,1,0
        }
        PolygonVertexIndex: *4 {
            a: 0,1,2,-4
        }
        LayerElementUV: 0 {
            Version: 101
            Name: "UVMap"
            MappingInformationType: "ByPolygonVertex"
            ReferenceInformationType: "Direct"
            UV: *8 {
                a: 0,0,1,0,1,1,0,1
            }
        }
        Layer: 0 {
            Version: 100
            LayerElement:  {
                Type: "LayerElementUV"
                TypedIndex: 0
            }
        }
    }
    Model: 100, "Model::Quad", "Mesh" {
        Version: 232
        Properties70:  {
            P: "Lcl Translation", "Lcl Translation", "", "A",0,0,0
            P: "Lcl Rotation", "Lcl Rotation", "", "A",0,0,0
            P: "Lcl Scaling", "Lcl Scaling", "", "A",1,1,1
        }
    }
    Material: 200, "Material::Mat", "MeshPhong" {
        Version: 102
        ShadingModel: "phong"
        DiffuseColor: 0.8,0.8,0.8
        SpecularColor: 0.2,0.2,0.2
    }
    Video: 400, "Video::tex", "Clip" {
        Version: 202
        Filename: "tex.png"
        RelativeFilename: "tex.png"
    }
    Texture: 300, "Texture::tex", "Texture" {
        Version: 202
        Type: "Clip"
        FileName: "tex.png"
    }
}
Connections:  {
    C: "OO",100,0
    C: "OO",1,100
    C: "OO",200,100
    C: "OO",400,300
    C: "OO",300,200,"DiffuseColor"
}
'''

# three r149 ASCII FBX 解析器只认 tab 缩进，空格缩进会被忽略
FBX = '\n'.join(
    ('\t' * ((len(line) - len(line.lstrip(' '))) // 4)) + line.lstrip(' ')
    if line.startswith(' ') else line
    for line in FBX.splitlines()
) + '\n'

os.makedirs(os.path.join(ROOT, 'old'), exist_ok=True)
os.makedirs(os.path.join(ROOT, 'new'), exist_ok=True)
with open(os.path.join(ROOT, 'quad.fbx'), 'w', encoding='utf-8') as f:
    f.write(FBX)
png(os.path.join(ROOT, 'old', 'tex.png'), (220, 40, 40), 3, 3)
png(os.path.join(ROOT, 'new', 'tex.png'), (40, 80, 220), 6, 6)
print('probe assets written to', ROOT)
