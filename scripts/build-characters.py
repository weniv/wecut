# 고른 그림 → desktop/characters/*.png + catalog.js (그림을 바꾸거나 더할 때만 돌리는 개발용, Python + Pillow)
#
#   python scripts/build-characters.py <그림 작업 폴더>
#
# 작업 폴더(회사 자산, 저장소에 없다)에 있어야 하는 것:
#   고른것.json            쓰기로 한 그림 id 목록
#   고르기/items.json      [{ id, g: 묶음, n: 이름 }]
#   다듬음/<묶음>/<id>.png  여백을 잘라 낸 투명 배경 PNG
# 긴 쪽을 800px 이하로 줄이고 256색으로 담는다 (평면 채색이라 눈으로 다르지 않고 크기는 1/5).
# 0.10.0까지 쓰던 그림은 retired.js에 있다. 그 그림을 넣은 프로젝트가 있으므로 PNG와 함께 지우지 않는다.
import json, os, re, sys
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'desktop', 'characters')
WORK = sys.argv[1]
MAX = 800

FRIENDS = [  # id, 이름, 영문, 생김새
    ('licat', '라이캣', 'Licat', '주황 갈기 사자탈을 쓴 고양이, 위니브 대표 캐릭터'), ('soulgom', '소울곰', 'SoulGom', '검은 단발 곰'), ('gary', '개리', 'Gary', '졸린 눈의 초록 개구리'),
    ('mura', '뮤라', 'Mura', '빨간 스카프를 맨 미어캣'), ('javadog', '자바독', 'JavaDog', '검은 귀가 긴 닥스훈트'), ('binky', '빙키', 'Binky', '흰 토끼'),
    ('ali', '알리', 'Ali', '눈이 큰 노란 친구'), ('benny', '베니', 'Benny', '주황 줄무늬 고양이'), ('hati', '하티', 'Hati', '회색 줄무늬 고양이'), ('zeezee', '지지', 'Zeezee', '귀가 큰 페넥여우'),
    ('rosy', '로지', 'Rosy', '회색 토끼'), ('sunny', '써니', 'Sunny', '보라 모자를 쓴 수달'), ('wade', '웨이드', 'Wade', '머리에 분홍 새를 얹은 나무늘보'), ('max', '맥스', 'Max', '체크 셔츠 캥거루'),
    ('izzy', '이지', 'Izzy', '외알 안경 오리너구리'), ('gina', '지나', 'Gina', '치타'), ('suri', '수리', 'Suri', '비니를 쓴 수달'), ('harry', '해리', 'Harry', '어항 헬멧을 쓴 해마'),
    ('plion', '플리온', 'Plion', '흰 머리털이 풍성한 독수리'), ('pika', '피카', 'Pika', '카피바라'), ('chilli', '칠리', 'Chilli', '빨간 머리 햄스터'), ('woongi', '웅이', 'Woongi', '안경 쓴 햄스터'),
    ('stella', '스텔라', 'Stella', '쿼카'), ('dino', '디노', 'Dino', '초록 트리케라톱스'), ('ona', '오나', 'Ona', '하늘색 해파리'), ('guruguru', '구루구루', 'Guruguru', '수염 긴 할아버지 고양이'),
    ('bella', '벨라', 'Bella', '우주 헬멧을 쓴 고래'), ('alosa', '알로사', 'Alosa', '초록 공룡'),
]
BY_NAME = {name: (fid, name, en, look) for fid, name, en, look in FRIENDS}
ORDER = [fid for fid, *_ in FRIENDS]

# 동작 이름 → 언제 쓰는지 (목록의 설명이자 찾기 낱말)
ACTIONS = {
    '안녕': '인사, 손 흔들기, 환영, 시작', '오른쪽 가리키기': '오른쪽을 보라고 할 때', '왼쪽 가리키기': '왼쪽을 보라고 할 때', '위 가리키기': '위를 보라고 할 때, 중요한 점', '아래 가리키기': '아래를 보라고 할 때, 설명란·링크',
    '엄지척': '최고, 좋아요, 추천', '박수': '칭찬, 축하, 짝짝', '깜짝 놀람': '헉, 충격, 놀라움', '궁금해요': '질문, 물음표, 갸우뚱', '생각 중': '고민, 생각, 잠깐', '아이디어': '전구, 떠오른 생각, 꿀팁', '느낌표': '발견, 알아차림, 주목',
    '당황': '땀, 곤란, 실수', '좌절': '실패, 슬픔, 망했다', '신남': '기쁨, 신나는 소식, 야호', '빵 터짐': '웃음, 폭소, ㅋㅋ', '펑펑 울기': '눈물, 슬픔, 감동', '버럭 화남': '분노, 짜증', '졸음': '잠, 지루함, 피곤',
    '하트': '사랑, 고마움', '반했어요': '하트, 감탄, 멋지다', '맞아요 O': '정답, 동그라미, 맞음', '아니에요 X': '오답, 엑스, 틀림, 금지', '쉿': '비밀, 조용히', '빼꼼': '빈 판에 글자를 얹어 쓰기, 엿보기', '돋보기': '찾기, 자세히 보기, 검색',
    '확성기': '알림, 공지, 발표', '마이크': '말하기, 진행, 인터뷰', '노트북': '작업, 공부, 개발', '축하': '폭죽, 완성, 파티',
}
BLANK = '빈 칸에 글자를 얹어 쓴다'
GROUPS = [  # 작업 폴더의 묶음, 새 id 앞말, 앱에 보이는 묶음 이름
    ('v1', 'mark', '화살표·강조'), ('v2', 'board', '말풍선·빈 판'), ('v3', 'media', '영상·방송'), ('v4', 'tech', '컴퓨터·AI'), ('v5', 'work', '일·돈'), ('v6', 'effect', '감정·효과'), ('w2', 'object', '사물'), ('v7', 'life', '제주·생활'),
]
FRIEND_GROUP, FACE_GROUP = '프렌즈', '프렌즈 얼굴'
RENAME = {'대화 로봇 말풍선': 'AI 대화 말풍선', '벌레 버그': '버그 벌레', '원 그래프': '원그래프', '막대 그래프': '막대그래프'}
WORDS = {  # 이름에 없는 찾기 낱말
    '화살표 오른쪽': '가리키기', '화살표 왼쪽': '가리키기', '화살표 위': '가리키기', '화살표 아래': '가리키기', '상승 화살표': '성장, 오름', '하락 화살표': '감소, 내림', '다시 하기 화살표': '반복, 새로 고침', '느낌표': '중요, 주의', '물음표': '질문, 궁금', '느낌표 물음표': '놀람, 뭐라고',
    '번쩍 강조선': '주목', '왕관': '1등, 최고', '폭발 모양': '강조, 짠', '녹화 중': '촬영, 화면 틀', '알림 종': '구독, 알림 설정', '엄지척': '좋아요, 추천, 손', '하트 손': '사랑, 고마움', '큐 사인 의자': '감독, 촬영',
    '마우스 화살표': '커서, 클릭', '손가락 커서': '클릭, 누르기', '자물쇠': '보안, 비밀번호', '방패': '보안, 안전', '톱니바퀴': '설정', '코드 창': '개발, 프로그래밍', '터미널 창': '명령어, 개발', '버그 벌레': '오류', '플러그 연결': '연동, MCP', '메일': '이메일, 편지',
    '올리기 구름': '업로드, 클라우드', '내려받기': '다운로드', '마법 지팡이': 'AI, 자동', 'AI 대화 말풍선': '챗봇', '알람 시계': '시간, 마감', '모래시계': '기다림, 시간', '돈다발': '현금, 수익', '동전 더미': '돈, 비용', '돼지 저금통': '저축, 절약', '경고 표시': '주의', '금지 표시': '안 됨',
    '계단 오르기': '목표, 단계', '산 정상': '목표 달성', '퍼즐': '맞추기, 해결', '하트 여러 개': '사랑', '색종이': '축하', '폭죽': '축하', '번개': '빠름, 충격', '어지러운 별': '혼란', '우울 구름': '슬픔, 짜증', '물음표 여러 개': '궁금, 혼란', '뿅 연기': '나타남, 사라짐', '먼지 구름': '달리기, 빠름',
    '찾기': '돋보기, 검색', '완료': '체크, 끝', '목표': '과녁', '마음': '하트', '대화': '말풍선', '로켓': '출시, 시작, 빠름', '불꽃': '열정, 인기', '도구': '설정, 고치기', '새싹': '시작, 성장', '실험': '연구, 과학', '기타': '',
}
STORY = {  # 위룸에서 쓰는 전신 이모티콘: 원래 제목 → 앱에서 찾기 쉬운 이름
    '라이캣의 독서 시간': ('라이캣 책 읽기', '독서, 공부'), '책더미에 파묻힌 로지': ('로지 책더미', '공부, 할 일이 많음'), '소울곰의 해냈다': ('소울곰 해냈다', '점프, 기쁨, 성공'), '빙키의 반가운 인사': ('빙키 반가운 인사', '안녕, 환영'), '개리의 집중 코딩': ('개리 집중 코딩', '노트북, 개발, 작업'),
    '뮤라의 번뜩이는 생각': ('뮤라 번뜩이는 생각', '아이디어, 전구'), '자바독의 잠깐 커피': ('자바독 커피', '휴식, 쉬는 시간'), '베니의 고마운 마음': ('베니 고마운 마음', '하트, 감사'), '하티의 충전 시간': ('하티 충전 시간', '잠, 휴식, 베개'), '지지의 응원 하트': ('지지 응원 하트', '하트, 응원'),
    '써니의 힘찬 출발': ('써니 힘찬 출발', '달리기, 시작'), '웨이드의 천천한 성장': ('웨이드 화분 물 주기', '성장, 새싹'), '맥스의 목표 달성': ('맥스 깃발', '목표 달성, 완료'), '지나의 알록달록 창작': ('지나 서핑보드', '여름, 바다'), '해리의 작은 발견': ('해리 실험', '연구, 발견'), '피카의 꼼꼼한 탐색': ('피카 돋보기', '찾기, 검색'),
    '웅이의 차곡차곡 정리': ('웅이 서류 정리', '폴더, 자료'), '오나의 둥실둥실 응원': ('오나 별 응원', '응원, 별'), '벨라의 꿈을 향해': ('벨라 꿈을 향해', '우주, 도전'), '라이캣의 오늘 할 일': ('라이캣 할 일 목록', '체크리스트, 계획'),
}

load = lambda name: json.load(open(os.path.join(WORK, name), encoding='utf-8'))
items = {item['id']: item for item in load('고르기/items.json')}
picked = load('고른것.json')
made = []
for pid in picked:
    item, number = items[pid], pid.split('-')[-1]
    entry = {'src': os.path.join(WORK, '다듬음', item['g'], pid + '.png')}
    prefix = item['g']
    friend = None
    if prefix in ORDER or prefix == 'friends':
        fid = prefix if prefix in ORDER else pid.split('-')[1]
        friend = next(f for f in FRIENDS if f[0] == fid)
        action = item['n'] if prefix in ORDER else item['n'].split(' ', 1)[1]
        entry.update(id=f'{fid}-{number}', name=f'{friend[1]} {action}', description=ACTIONS[action], group=FRIEND_GROUP)
    elif prefix == 'w1':
        name, words = STORY[item['n']]
        friend = BY_NAME[name.split(' ')[0]]
        entry.update(id=f'{friend[0]}-story-{number}', name=name, description=words, group=FRIEND_GROUP)
    elif prefix == 'w4':
        friend = BY_NAME[item['n'].replace(' 얼굴', '')]
        entry.update(id=f'{friend[0]}-face', name=item['n'], description=friend[3], group=FACE_GROUP)
    else:
        _, head, group = next(g for g in GROUPS if g[0] == prefix)
        name = RENAME.get(item['n'], item['n'])
        entry.update(id=f'{head}-{number}', name=name, description=BLANK if prefix == 'v2' else WORDS.get(name, ''), group=group)
    if friend:
        entry.update(friend=friend[1], en=friend[2])
    made.append(entry)

rank = {name: index for index, name in enumerate([FRIEND_GROUP, FACE_GROUP] + [g[2] for g in GROUPS])}
made.sort(key=lambda e: (rank[e['group']], ORDER.index(next(f[0] for f in FRIENDS if f[1] == e['friend'])) if e.get('friend') else 0, '-story-' in e['id'], e['id']))
names, ids = [e['name'] for e in made], [e['id'] for e in made]
assert len(set(names)) == len(names) and len(set(ids)) == len(ids), '이름이나 id가 겹친다'

retired = set(re.findall(r'"file": "([^"]+)"', open(os.path.join(OUT, 'retired.js'), encoding='utf-8').read()))
for name in os.listdir(OUT):
    if name.endswith('.png') and name not in retired:
        os.remove(os.path.join(OUT, name))
lines, total = [], 0
for e in made:
    im = Image.open(e['src']).convert('RGBA')
    im.thumbnail((MAX, MAX), Image.LANCZOS)
    file = e['id'] + '.png'
    assert file not in retired, file
    path = os.path.join(OUT, file)
    im.quantize(256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE).save(path, optimize=True)
    total += os.path.getsize(path)
    row = {'id': e['id'], 'name': e['name'], 'en': e.get('en', ''), 'description': e['description'], 'group': e['group'], **({'friend': e['friend']} if e.get('friend') else {}), 'file': file, 'width': im.width, 'height': im.height}
    lines.append('  ' + json.dumps(row, ensure_ascii=False) + ',\n')
with open(os.path.join(OUT, 'catalog.js'), 'w', encoding='utf-8', newline='\n') as f:
    f.write('// 앱에 들어 있는 그림: 위니브 프렌즈 이모티콘과 영상용 사물·표시 (scripts/build-characters.py가 만든다. 손으로 고치지 않는다).\n')
    f.write('// 그림은 같은 폴더의 PNG(투명 배경, 여백을 잘라 낸 것)다. 사용자는 캐릭터 폴더에 PNG를 더 넣을 수 있다 (main/characters.cjs).\n')
    f.write('import { RETIRED_CHARACTERS } from "./retired.js";\n\n')
    f.write('const CHARACTERS = [\n' + ''.join(lines) + '];\n\n')
    f.write('/** retired: 예전 프로젝트에서만 보이는 그림. 고르는 목록에는 나오지 않는다 */\n')
    f.write('export const BUILTIN_CHARACTERS = [...CHARACTERS, ...RETIRED_CHARACTERS.map((item) => ({ ...item, retired: true }))];\n')
print(len(made), '장', total // 1024 // 1024, 'MB')
