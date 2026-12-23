import os
import struct
import zipfile
import zlib

ROOT = r'E:/PY/管道建模工具/交付版'
SRC = os.path.join(ROOT, '输气站可视化系统_v1.0.zip')
TMP = SRC + '.tmp2'
TARGET = '输气站可视化系统/管道程序化建模工具.html'
TARGET_FILE = os.path.join(ROOT, '输气站可视化系统', '管道程序化建模工具.html')

LOCAL = '<IHHHHHIIIHH'
CENTRAL = '<IHHHHHHIIIHHHHHII'
EOCD = '<IHHHHIIH'


def dos_time(dt):
    return (dt[3] << 11) | (dt[4] << 5) | (dt[5] // 2)


def dos_date(dt):
    return ((dt[0] - 1980) << 9) | (dt[1] << 5) | dt[2]


def raw_entry(fin, info):
    fin.seek(info.header_offset)
    head = fin.read(30)
    if len(head) < 30 or struct.unpack('<I', head[:4])[0] != 0x04034b50:
        raise RuntimeError('bad local header: ' + info.filename)
    _, _, _, _, _, _, _, _, _, name_len, extra_len = struct.unpack(LOCAL, head)
    name = fin.read(name_len)
    extra = fin.read(extra_len)
    data = fin.read(info.compress_size)
    return name, data, extra


zf = zipfile.ZipFile(SRC)
infos = [i for i in zf.infolist() if i.filename != TARGET]
zf.close()

with open(SRC, 'rb') as fin, open(TMP, 'wb') as fout, open(TARGET_FILE, 'rb') as tf:
    central = []
    for info in infos:
        name, data, _ = raw_entry(fin, info)
        extra = info.extra or b''
        flag = info.flag_bits & ~0x08
        dt = dos_time(info.date_time), dos_date(info.date_time)
        offset = fout.tell()
        fout.write(struct.pack(LOCAL, 0x04034b50, 20, flag, info.compress_type,
                               dt[0], dt[1], info.CRC, info.compress_size, info.file_size,
                               len(name), len(extra)))
        fout.write(name)
        fout.write(extra)
        fout.write(data)
        central.append((info, offset, flag, info.compress_type, info.CRC,
                        info.compress_size, info.file_size, name, extra,
                        info.comment or b''))

    content = tf.read()
    co = zlib.compressobj(6, zlib.DEFLATED, -15)
    packed = co.compress(content) + co.flush()
    crc_new = zlib.crc32(content) & 0xffffffff
    name = TARGET.encode('utf-8')
    extra = b''
    flag = 0x800
    dt = dos_time((2026, 11, 26, 19, 0, 0)), dos_date((2026, 11, 26, 19, 0, 0))
    offset = fout.tell()
    fout.write(struct.pack(LOCAL, 0x04034b50, 20, flag, 8, dt[0], dt[1],
                           crc_new, len(packed), len(content), len(name), len(extra)))
    fout.write(name)
    fout.write(packed)

    cd_start = fout.tell()
    for info, off, flag, method, crc, csize, usize, nm, extra, comment in central:
        ch = struct.pack(CENTRAL, 0x02014b50, info.create_version, info.extract_version,
                         flag, method, dos_time(info.date_time), dos_date(info.date_time),
                         crc, csize, usize, len(nm), len(extra), len(comment), getattr(info, 'volume', 0),
                         info.internal_attr, info.external_attr, off)
        fout.write(ch)
        fout.write(nm)
        fout.write(extra)
        fout.write(comment)

    new_info = zipfile.ZipInfo(TARGET, (2026, 11, 26, 19, 0, 0))
    ch = struct.pack(CENTRAL, 0x02014b50, new_info.create_version, new_info.extract_version,
                     flag, 8, dt[0], dt[1], crc_new, len(packed), len(content),
                     len(name), len(extra), 0, 0, 0, 0o600 << 16, offset)
    fout.write(ch)
    fout.write(name)

    cd_size = fout.tell() - cd_start
    fout.write(struct.pack(EOCD, 0x06054b50, 0, 0, len(central) + 1, len(central) + 1,
                           cd_size, cd_start, 0))

os.replace(TMP, SRC)
print('repacked', os.path.getsize(SRC), 'bytes,', len(central) + 1, 'entries')
