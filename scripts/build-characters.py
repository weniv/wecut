# 위니브 프렌즈 원화 → desktop/characters/*.png + catalog.js (캐릭터를 바꾸거나 더할 때만 돌리는 개발용, Python + Pillow)
#
# 원본 (회사 자산, 같은 상위 폴더의 다른 저장소):
#   ../wenivspace/assets/위니브프렌즈.fig          Figma 파일(ZIP). 안의 images/에 1000px 투명 배경 캐릭터 원화가 있다.
#                                                  이름은 wenivspace의 assets/img/npcs/README.md 와 FE/src/game/npcs.ts(FRIEND_NAMES)를 따랐다.
#   ../weniv_friends_design_asset/weniv_profile/   흰 테두리 스티커 그림 (프로필용)
# 투명한 여백을 잘라 내고 긴 쪽을 900px 이하로 줄여 PNG로 쓴다.
#   python scripts/build-characters.py
import io, json, os, zipfile
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PARENT = os.path.dirname(ROOT)
OUT = os.path.join(ROOT, 'desktop', 'characters')
FIG = os.path.join(PARENT, 'wenivspace', 'assets', '위니브프렌즈.fig')
PROFILE = os.path.join(PARENT, 'weniv_friends_design_asset', 'weniv_profile')

# (id, 한국어 이름, 영문 이름, 설명, (원본 종류, fig 안 그림 이름 앞 8자리 또는 프로필 파일 이름))
ITEMS = [
    ('licat', '라이캣', 'Licat', '주황 갈기 사자. 위니브 대표 캐릭터', ('fig', '0df0cd04')),
    ('binky', '빙키', 'Binky', '흰 토끼, 분홍 하트 셔츠', ('fig', '152fce2c')),
    ('mura', '뮤라', 'Mura', '미어캣, 빨간 스카프', ('fig', '40fb8f9c')),
    ('soulgom', '소울곰', 'SoulGom', '검은 단발 곰, 주황 티셔츠', ('fig', '467fc3d7')),
    ('javadog', '자바독', 'JavaDog', '검은 늘어진 귀의 개', ('fig', '8fb43753')),
    ('hati', '하티', 'Hati', '회색 줄무늬 고양이', ('fig', '2af73d8f')),
    ('benny', '베니', 'Benny', '주황 줄무늬 고양이', ('fig', 'd7eedee1')),
    ('ali', '알리', 'Ali', '노란 고양이, 파란 R 셔츠', ('fig', 'aa9fbc1b')),
    ('zeezee', '지지', 'Zeezee', '페넥여우, 코랄 후드티', ('fig', 'c06e0673')),
    ('rosy', '로지', 'Rosy', '회색 토끼, 빨간 망토', ('fig', '754262d1')),
    ('max', '맥스', 'Max', '캥거루, 초록 체크 셔츠', ('fig', 'f2354c7f')),
    ('wade', '웨이드', 'Wade', '나무늘보, 머리 위 분홍 새', ('fig', '5a7c1b20')),
    ('sunny', '써니', 'Sunny', '수달, 보라 모자', ('fig', '8d756d26')),
    ('woongi', '웅이', 'Woongi', '햄스터', ('fig', '4e98dd86')),
    ('ona', '오나', 'Ona', '하늘색 해파리', ('fig', 'ff85b6b2')),
    ('alosa', '알로사', 'Alosa', '초록 공룡 풍선', ('fig', 'd80c5bf4')),
    ('gary-sticker', '개리 (스티커)', 'Gary', '초록 개구리, 빨간 리본 (흰 테두리 스티커)', ('profile', '100x100.png')),
    ('licat-gift', '라이캣 선물 (스티커)', 'Licat', '선물 상자 속 라이캣 (흰 테두리 스티커)', ('profile', '67x100.png')),
    ('ali-sticker', '알리 (스티커)', 'Ali', '노란 고양이 (흰 테두리 스티커)', ('profile', '78x100.png')),
    ('binky-sticker', '빙키 (스티커)', 'Binky', '흰 토끼 (흰 테두리 스티커)', ('profile', '53x100_1.png')),
    ('zeezee-sticker', '지지 하트 (스티커)', 'Zeezee', '하트를 든 페넥여우 (흰 테두리 스티커)', ('profile', '90x100.png')),
    ('dino-heart', '디노 하트 (스티커)', 'Dino', '하트를 든 초록 공룡 (흰 테두리 스티커)', ('profile', '87x100.png')),
]

fig = zipfile.ZipFile(FIG)
fig_names = {n[7:15]: n for n in fig.namelist() if n.startswith('images/') and len(n) > 8}
catalog = []
MAX = 900
for cid, name, en, desc, (kind, src) in ITEMS:
    im = Image.open(io.BytesIO(fig.read(fig_names[src]))) if kind == 'fig' else Image.open(os.path.join(PROFILE, src))
    im = im.convert('RGBA')
    bbox = im.getchannel('A').point(lambda a: 255 if a > 8 else 0).getbbox()
    im = im.crop(bbox)
    scale = min(1, MAX / max(im.size))
    if scale < 1:
        im = im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
    path = os.path.join(OUT, cid + '.png')
    im.save(path, optimize=True)
    catalog.append({'id': cid, 'name': name, 'en': en, 'description': desc, 'file': cid + '.png', 'width': im.width, 'height': im.height})
    print(cid, im.size, os.path.getsize(path) // 1024, 'KB')

with open(os.path.join(OUT, 'catalog.js'), 'w', encoding='utf-8', newline='\n') as f:
    f.write('// 앱에 들어 있는 위니브 프렌즈 캐릭터 (scratch/build_characters.py가 원화에서 만든다).\n')
    f.write('// 그림은 같은 폴더의 PNG(투명 배경, 여백을 잘라 낸 것)다. 사용자는 캐릭터 폴더에 PNG를 더 넣을 수 있다 (main/characters.cjs).\n')
    f.write('export const BUILTIN_CHARACTERS = ' + json.dumps(catalog, ensure_ascii=False, indent=2) + ';\n')
