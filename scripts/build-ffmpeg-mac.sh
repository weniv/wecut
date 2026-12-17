#!/usr/bin/env bash
# Mac용 ffmpeg를 소스로 빌드한다 (GitHub Actions의 Mac에서, 또는 Xcode 명령줄 도구가 있는 Mac에서).
#
# 까닭: ffmpeg-static이 받는 Mac 빌드는 --enable-nonfree라 다시 배포할 수 없다("nonfree and unredistributable").
# 여기서는 FFmpeg 6.1.1과 x264만으로, wecut에 필요한 기능만 넣어 GPL로 빌드한다.
# 외부 라이브러리를 저절로 찾지 않게(--disable-autodetect) 해서 Homebrew 라이브러리에 기대지 않는 실행 파일 하나가 나온다.
#
# 결과:
#   engines/darwin-<cpu>/ffmpeg                                   설치판에 넣는 실행 파일 (electron-builder.yml)
#   release/wecut-<버전>-ffmpeg-source-mac.tar.gz           GPL 대응 소스 (FFmpeg·x264 원본, 이 스크립트, 빌드 설정)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p "require('$ROOT/package.json').version")"
ARCH="$(uname -m)"
NODE_ARCH="$([ "$ARCH" = "x86_64" ] && echo x64 || echo arm64)"
OUT="$ROOT/engines/darwin-$NODE_ARCH"
WORK="$(mktemp -d)"
PREFIX="$WORK/prefix"
trap 'rm -rf "$WORK"' EXIT

FFMPEG_VERSION="6.1.1"
FFMPEG_URL="https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz"
FFMPEG_SHA256="8684f4b00f94b85461884c3719382f1261f0d9eb3d59640a1f4ac0873616f968"
X264_COMMIT="b35605ace3ddf7c1a5d67a2eb553f034aef41d55"
X264_URL="https://code.videolan.org/videolan/x264.git"

command -v pkg-config >/dev/null || brew install pkg-config

fetch() {
  curl -fsSL -o "$WORK/$2" "$1"
  echo "$3  $WORK/$2" | shasum -a 256 -c -
}

fetch "$FFMPEG_URL" "ffmpeg-$FFMPEG_VERSION.tar.xz" "$FFMPEG_SHA256"
# The archive endpoint can return an anti-bot HTML page with HTTP 200. Fetch the
# pinned Git object instead: Git verifies its objects and we require the exact
# commit before creating the corresponding-source archive used below.
git init -q "$WORK/x264-git"
git -C "$WORK/x264-git" fetch --quiet --depth=1 "$X264_URL" "$X264_COMMIT"
test "$(git -C "$WORK/x264-git" rev-parse FETCH_HEAD)" = "$X264_COMMIT"
git -C "$WORK/x264-git" archive --format=tar --prefix="x264-$X264_COMMIT/" FETCH_HEAD | bzip2 > "$WORK/x264-$X264_COMMIT.tar.bz2"
X264_SHA256="$(shasum -a 256 "$WORK/x264-$X264_COMMIT.tar.bz2" | cut -d ' ' -f 1)"

JOBS="$(sysctl -n hw.ncpu)"
export MACOSX_DEPLOYMENT_TARGET=12.0

# x264 (정적 라이브러리)
tar -xjf "$WORK/x264-$X264_COMMIT.tar.bz2" -C "$WORK"
(cd "$WORK/x264-$X264_COMMIT" && ./configure --prefix="$PREFIX" --enable-static --disable-cli --enable-pic && make -j"$JOBS" && make install)

# FFmpeg
FFMPEG_CONFIGURE=(
  --prefix="$PREFIX"
  --enable-gpl
  --disable-autodetect
  --enable-zlib
  --enable-videotoolbox
  --enable-audiotoolbox
  --enable-libx264
  --disable-ffplay
  --disable-ffprobe
  --disable-doc
  --disable-debug
  --disable-network
  --pkg-config-flags=--static
  --extra-cflags="-I$PREFIX/include -mmacosx-version-min=12.0"
  --extra-ldflags="-L$PREFIX/lib -mmacosx-version-min=12.0"
)
tar -xJf "$WORK/ffmpeg-$FFMPEG_VERSION.tar.xz" -C "$WORK"
(cd "$WORK/ffmpeg-$FFMPEG_VERSION" && PKG_CONFIG_PATH="$PREFIX/lib/pkgconfig" ./configure "${FFMPEG_CONFIGURE[@]}" && make -j"$JOBS")

BIN="$WORK/ffmpeg-$FFMPEG_VERSION/ffmpeg"
# 시스템 라이브러리 말고는 기대지 않는지, 다시 배포할 수 있는 라이선스인지 확인한다
if otool -L "$BIN" | tail -n +2 | grep -vE "^\s+(/usr/lib/|/System/Library/)"; then
  echo "시스템 밖 라이브러리에 기대는 ffmpeg가 나왔어요." >&2
  exit 1
fi
LICENSE_LINE="$("$BIN" -hide_banner -L | head -n 2 | tr '\n' ' ')"
echo "$LICENSE_LINE" | grep -q "GNU General Public License" || { echo "라이선스가 GPL이 아니에요: $LICENSE_LINE" >&2; exit 1; }
"$BIN" -hide_banner -encoders | grep -q libx264

mkdir -p "$OUT"
cp "$BIN" "$OUT/ffmpeg"
chmod 755 "$OUT/ffmpeg"

# GPL 대응 소스 묶음
SRC="$WORK/wecut-$VERSION-ffmpeg-source-mac"
mkdir -p "$SRC" "$ROOT/release"
cp "$WORK/ffmpeg-$FFMPEG_VERSION.tar.xz" "$WORK/x264-$X264_COMMIT.tar.bz2" "$0" "$SRC/"
cp "$WORK/ffmpeg-$FFMPEG_VERSION/COPYING.GPLv3" "$SRC/COPYING.GPLv3"
{
  echo "wecut $VERSION — Mac(Apple 실리콘)판에 들어 있는 ffmpeg의 대응 소스 (GPL v3)"
  echo
  echo "이 묶음의 소스로 wecut의 Mac판 ffmpeg(resources/ffmpeg/ffmpeg)를 그대로 다시 만들 수 있습니다."
  echo "- ffmpeg-$FFMPEG_VERSION.tar.xz   FFmpeg 공식 배포본 ($FFMPEG_URL, SHA-256 $FFMPEG_SHA256)"
  echo "- x264-$X264_COMMIT.tar.bz2   x264 pinned commit $X264_COMMIT ($X264_URL, archive SHA-256 $X264_SHA256)"
  echo "- build-ffmpeg-mac.sh   빌드에 쓴 스크립트 (wecut 저장소의 scripts/build-ffmpeg-mac.sh)"
  echo
  echo "FFmpeg configure: ${FFMPEG_CONFIGURE[*]}"
  echo "x264 configure: --enable-static --disable-cli --enable-pic"
  echo "빌드 환경: macOS $(sw_vers -productVersion) $ARCH, $(clang --version | head -n 1)"
  echo "라이선스: $LICENSE_LINE"
  echo
  echo "wecut 앱은 ffmpeg를 별도 프로그램으로 실행할 뿐 함께 빌드(링크)하지 않습니다."
  echo "문의: https://github.com/weniv/wenote-releases/issues"
} > "$SRC/README.txt"
tar -czf "$ROOT/release/wecut-$VERSION-ffmpeg-source-mac.tar.gz" -C "$WORK" "$(basename "$SRC")"
echo "ffmpeg: $OUT/ffmpeg"
echo "소스 묶음: $ROOT/release/wecut-$VERSION-ffmpeg-source-mac.tar.gz"
