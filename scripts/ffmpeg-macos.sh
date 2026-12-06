#!/usr/bin/env bash
# Copyright (C) 2026 Lorekeeper49
#
# This file is part of ClipWorld.
#
# ClipWorld is free software: you can redistribute it and/or modify it under the terms of the GNU
# General Public License as published by the Free Software Foundation, either version 3 of the
# License, or (at your option) any later version.
#
# ClipWorld is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without
# even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU
# General Public License for more details.
#
# You should have received a copy of the GNU General Public License along with ClipWorld. If not,
# see <https://www.gnu.org/licenses/>.

# Builds the ffmpeg and ffprobe that ClipWorld bundles on macOS, or puts together their complete
# source code. FFmpeg-Builds, which makes the Windows and Linux builds, makes none for macOS, so
# ClipWorld builds its own from the versions pinned in scripts/ffmpeg-macos.json: the same FFmpeg
# commit, and the same x264, x265, libvpx, SVT-AV1, dav1d and Rubber Band commits, as FFmpeg-Builds
# uses for the other systems (LAME, Opus, Ogg and Vorbis are their release archives).
#
# Every library is linked in statically: the programs need nothing but macOS itself (12 or later).
#
#   scripts/ffmpeg-macos.sh build <output folder>
#       On a Mac: builds for the Mac's own processor and writes <release>-arm64.tar.xz (Apple
#       silicon) or <release>-x64.tar.xz (Intel), holding bin/ffmpeg, bin/ffprobe, LICENSE.txt and
#       BUILD.txt. Needs Xcode's command line tools, node, and (from Homebrew) nasm, meson, ninja
#       and pkgconf.
#   scripts/ffmpeg-macos.sh source <output folder>
#       On a Mac or Linux: writes <release>-source.tar, the complete source code of those programs
#       (FFmpeg, every library in them, and this script with its pins), as the GPL asks of anyone
#       who hands out the programs. Needs git, node and xz.
#
# GitHub Actions runs both (.github/workflows/ffmpeg-macos.yml), so neither has to run on your
# own computer.
set -euo pipefail

mode="${1:-}"
[ "$mode" = build ] || [ "$mode" = source ] || { echo "Usage: scripts/ffmpeg-macos.sh build|source <output folder>" >&2; exit 2; }
root="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "${2:?Usage: scripts/ffmpeg-macos.sh build|source <output folder>}"
out="$(cd "$2" && pwd)"
pins="$root/scripts/ffmpeg-macos.json"
pin() { node -p "const v = require(process.argv[1]).${1}; if (v === undefined) throw new Error('missing ${1}'); v" "$pins"; }
release="$(pin release)"
ffmpeg_version="$(pin ffmpegVersion)"
ffmpeg_commit="$(pin ffmpegCommit)"
macos_min="$(pin macosMin)"
git_names="$(node -p "Object.keys(require(process.argv[1]).git).join(' ')" "$pins")"
archive_names="$(node -p "Object.keys(require(process.argv[1]).archives).join(' ')" "$pins")"

[ "$mode" = source ] || [ "$(uname -s)" = Darwin ] || { echo "Building needs a Mac (the source mode works anywhere)." >&2; exit 1; }

sha256() { if command -v sha256sum > /dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
src="$work/src"
mkdir -p "$src"

# ---------------------------------------------------------------- sources

# A git repository at one commit: the commit id itself vouches for every file.
fetch_git() { # <folder> <repository> <commit>
  echo "=== $1: $2 at $3"
  git init -q "$src/$1"
  git -C "$src/$1" fetch -q --depth 1 "$2" "$3"
  git -C "$src/$1" checkout -q FETCH_HEAD
  [ "$(git -C "$src/$1" rev-parse HEAD)" = "$3" ] || { echo "$1: got another commit than $3" >&2; exit 1; }
}

# A release archive, checked against its SHA-256.
fetch_archive() { # <name>
  local url sum file
  url="$(pin "archives.$1.url")"
  sum="$(pin "archives.$1.sha256")"
  file="$src/$(basename "$url")"
  echo "=== $1: $url"
  curl -fsSL --retry 3 -o "$file" "$url"
  [ "$(sha256 "$file")" = "$sum" ] || { echo "$1: checksum mismatch for $url" >&2; exit 1; }
}

fetch_git ffmpeg https://github.com/FFmpeg/FFmpeg.git "$ffmpeg_commit"
for name in $git_names; do fetch_git "$name" "$(pin "git.$name.repo")" "$(pin "git.$name.commit")"; done
for name in $archive_names; do fetch_archive "$name"; done

if [ "$mode" = source ]; then
  name="$release-source"
  stage="$work/$name"
  mkdir -p "$stage/libraries" "$stage/build"
  echo "=== Packing the source"
  git -C "$src/ffmpeg" archive --format=tar --prefix="ffmpeg-$ffmpeg_version/" HEAD | xz -T0 > "$stage/ffmpeg-$ffmpeg_version.tar.xz"
  for lib in $git_names; do
    commit="$(pin "git.$lib.commit")"
    git -C "$src/$lib" archive --format=tar --prefix="$lib-$commit/" HEAD | xz -T0 > "$stage/libraries/$lib-$commit.tar.xz"
  done
  for lib in $archive_names; do mv "$src/$(basename "$(pin "archives.$lib.url")")" "$stage/libraries/"; done
  cp "$root/scripts/ffmpeg-macos.sh" "$root/scripts/ffmpeg-macos.json" "$stage/build/"
  cat > "$stage/README.txt" <<EOF
Complete source code of the ffmpeg and ffprobe that ClipWorld bundles on macOS
($release-arm64.tar.xz and $release-x64.tar.xz).

  ffmpeg-$ffmpeg_version.tar.xz   FFmpeg, at commit $ffmpeg_commit
  libraries/                     every library built into them, exactly as used
  build/ffmpeg-macos.sh          the script that built them, with every configure option
  build/ffmpeg-macos.json        the versions it pins

To build them again on a Mac, put ffmpeg-macos.sh in a folder called "scripts" next to
ffmpeg-macos.json, and run:  bash scripts/ffmpeg-macos.sh build <output folder>
It downloads these same sources and checks each one: git commits by their id, archives by
the SHA-256 in ffmpeg-macos.json.

FFmpeg and these programs are free software under the GNU General Public License, version 3.
EOF
  tar -cf "$out/$name.tar" -C "$work" "$name"
  echo "Wrote $out/$name.tar ($(du -h "$out/$name.tar" | cut -f1))"
  exit 0
fi

# ---------------------------------------------------------------- build

case "$(uname -m)" in
  arm64) arch=arm64; vpx_cpu=arm64 ;;
  x86_64) arch=x64; vpx_cpu=x86_64 ;;
  *) echo "Unknown processor: $(uname -m)" >&2; exit 1 ;;
esac
prefix="$work/prefix"
mkdir -p "$prefix/lib/pkgconfig"
jobs="$(sysctl -n hw.ncpu)"
export MACOSX_DEPLOYMENT_TARGET="$macos_min"
# Only the libraries built here: nothing installed by Homebrew may be linked in.
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
unset PKG_CONFIG_PATH
export CC=clang CXX=clang++
cmake_args=(
  -DCMAKE_BUILD_TYPE=Release
  -DCMAKE_INSTALL_PREFIX="$prefix"
  -DCMAKE_INSTALL_LIBDIR=lib
  -DCMAKE_PREFIX_PATH="$prefix"
  -DCMAKE_OSX_DEPLOYMENT_TARGET="$macos_min"
  -DCMAKE_POLICY_VERSION_MINIMUM=3.5
  -DBUILD_SHARED_LIBS=OFF
)
meson_args=(--prefix="$prefix" --libdir=lib --buildtype=release --default-library=static)
unpack() { # <name>: unpacks a release archive and enters it
  local file="$src/$(basename "$(pin "archives.$1.url")")"
  mkdir -p "$src/$1-build"
  tar -xf "$file" -C "$src/$1-build" --strip-components 1
  cd "$src/$1-build"
}

echo "=== x264"
cd "$src/x264"
./configure --prefix="$prefix" --enable-static --enable-pic --disable-cli --disable-lavf --disable-swscale --disable-ffms --disable-gpac --disable-lsmash
make -j"$jobs" && make install

echo "=== x265 (8-bit: the only depth ClipWorld exports)"
cd "$src/x265"
{ echo '#include <cstdint>'; cat source/dynamicHDR10/json11/json11.cpp; } > json11.cpp && mv json11.cpp source/dynamicHDR10/json11/json11.cpp
cmake -S source -B build "${cmake_args[@]}" -DENABLE_SHARED=OFF -DENABLE_CLI=OFF -DCMAKE_ASM_NASM_FLAGS=-w-macro-params-legacy
cmake --build build -j "$jobs" && cmake --install build
# x265 writes its pkg-config file only when git can name the release it was tagged as, and a copy of
# a single commit has no tags: write it here. A static x265 needs the C++ library linked in after it.
if [ ! -f "$prefix/lib/pkgconfig/x265.pc" ]; then
  cat > "$prefix/lib/pkgconfig/x265.pc" <<EOF
prefix=$prefix
libdir=\${prefix}/lib
includedir=\${prefix}/include

Name: x265
Description: H.265/HEVC video encoder
Version: 0.0+$(pin git.x265.commit | cut -c1-7)
Libs: -L\${libdir} -lx265
Libs.private: -lc++
Cflags: -I\${includedir}
EOF
fi
grep -q '^Libs.private:.*-lc++' "$prefix/lib/pkgconfig/x265.pc" || echo "Libs.private: -lc++" >> "$prefix/lib/pkgconfig/x265.pc"

echo "=== libvpx"
cd "$src/libvpx"
./configure --prefix="$prefix" --target="$vpx_cpu-darwin$(uname -r | cut -d. -f1)-gcc" --disable-shared --enable-static --enable-pic \
  --disable-examples --disable-tools --disable-docs --disable-unit-tests --enable-vp9-highbitdepth
make -j"$jobs" && make install

echo "=== SVT-AV1"
cmake -S "$src/svtav1" -B "$src/svtav1/build" "${cmake_args[@]}" -DBUILD_TESTING=OFF -DBUILD_APPS=OFF -DSVT_AV1_LTO=OFF
cmake --build "$src/svtav1/build" -j "$jobs" && cmake --install "$src/svtav1/build"

echo "=== dav1d"
meson setup "$src/dav1d/build" "$src/dav1d" "${meson_args[@]}" -Denable_tools=false -Denable_tests=false -Denable_examples=false
ninja -C "$src/dav1d/build" && ninja -C "$src/dav1d/build" install

echo "=== Rubber Band (Apple's vDSP for its FFT, its own resampler)"
CXXFLAGS="-include stddef.h" meson setup "$src/rubberband/build" "$src/rubberband" "${meson_args[@]}" \
  -Dfft=vdsp -Dresampler=builtin -Djni=disabled -Dladspa=disabled -Dlv2=disabled -Dvamp=disabled -Dcmdline=disabled -Dtests=disabled
ninja -C "$src/rubberband/build" && ninja -C "$src/rubberband/build" install
# FFmpeg links Rubber Band with -lstdc++, which macOS no longer has: point that name at libc++.
ln -sf "$(xcrun --show-sdk-path)/usr/lib/libc++.tbd" "$prefix/lib/libstdc++.tbd"

echo "=== LAME"
unpack lame
# LAME still calls undeclared ID3 functions, which newer C standards refuse.
ac_cv_prog_cc_c23=no CFLAGS="-O2 -DNDEBUG -Wno-implicit-function-declaration" \
  ./configure --prefix="$prefix" --disable-shared --enable-static --disable-frontend --disable-decoder --disable-dependency-tracking
make -j"$jobs" && make install

echo "=== Opus"
unpack opus
./configure --prefix="$prefix" --disable-shared --enable-static --disable-doc --disable-extra-programs --disable-dependency-tracking
make -j"$jobs" && make install

echo "=== Ogg"
unpack ogg
./configure --prefix="$prefix" --disable-shared --enable-static --disable-dependency-tracking
make -j"$jobs" && make install

echo "=== Vorbis"
unpack vorbis
# Its configure passes an old Apple compiler flag that today's clang rejects.
perl -pi -e 's/ -force_cpusubtype_ALL//g' configure
./configure --prefix="$prefix" --disable-shared --enable-static --with-pic --with-ogg="$prefix" --disable-oggtest --disable-docs --disable-examples --disable-dependency-tracking
make -j"$jobs" && make install

echo "=== FFmpeg $ffmpeg_version"
ffmpeg_options=(
  --enable-gpl --enable-version3
  --disable-autodetect --enable-zlib --enable-bzlib --enable-iconv --enable-pthreads
  --enable-videotoolbox --enable-audiotoolbox
  --enable-libx264 --enable-libx265 --enable-libvpx --enable-libsvtav1 --enable-libdav1d
  --enable-libmp3lame --enable-libopus --enable-libvorbis --enable-librubberband
  --disable-shared --enable-static --pkg-config-flags=--static
  --disable-debug --disable-doc --disable-ffplay
)
cd "$src/ffmpeg"
# Linked in by hand: the C++ library (x265, Rubber Band), Accelerate (Rubber Band), and macOS's iconv,
# which is its own library there and which configure leaves out.
./configure --prefix="$prefix" --cc=clang --cxx=clang++ \
  --extra-cflags="-I$prefix/include" --extra-ldflags="-L$prefix/lib" --extra-libs="-lc++ -liconv -framework Accelerate" \
  "${ffmpeg_options[@]}"
make -j"$jobs"

echo "=== Checking the result"
for b in ffmpeg ffprobe; do
  foreign="$(otool -L "$b" | tail -n +2 | awk '{print $1}' | grep -v -e '^/usr/lib/' -e '^/System/Library/' || true)"
  [ -z "$foreign" ] || { echo "$b links to libraries macOS does not have: $foreign" >&2; exit 1; }
  minos="$(otool -l "$b" | awk '/LC_BUILD_VERSION/ { found = 1 } found && $1 == "minos" { print $2; exit }')"
  [ "$minos" = "$macos_min" ] || { echo "$b needs macOS $minos, not $macos_min" >&2; exit 1; }
done
./ffmpeg -hide_banner -version | head -1
encoders="$(./ffmpeg -hide_banner -encoders)"
for e in libx264 libx265 libvpx-vp9 libsvtav1 libmp3lame libopus libvorbis aac prores_ks gif h264_videotoolbox hevc_videotoolbox; do
  grep -q " $e " <<< "$encoders" || { echo "Missing encoder: $e" >&2; exit 1; }
done
./ffmpeg -hide_banner -decoders | grep -q ' libdav1d ' || { echo "Missing decoder: libdav1d" >&2; exit 1; }
./ffmpeg -hide_banner -filters | grep -q ' rubberband ' || { echo "Missing filter: rubberband" >&2; exit 1; }
# Encode a moment of picture and sound with each software encoder.
for e in libx264 libx265 libvpx-vp9 libsvtav1; do
  ./ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc2=s=320x240:d=0.5 -c:v "$e" -pix_fmt yuv420p -f null - || { echo "$e failed to encode" >&2; exit 1; }
done
for e in libmp3lame libopus libvorbis; do
  ./ffmpeg -hide_banner -loglevel error -f lavfi -i sine=d=0.5:sample_rate=48000 -af rubberband=pitch=1.1 -c:a "$e" -f null - || { echo "$e failed to encode" >&2; exit 1; }
done

name="$release-$arch"
stage="$work/$name"
mkdir -p "$stage/bin"
strip -x -o "$stage/bin/ffmpeg" ffmpeg
strip -x -o "$stage/bin/ffprobe" ffprobe
# Apple silicon runs only signed programs: strip removed the linker's ad-hoc signature, so sign again.
codesign --force --sign - "$stage/bin/ffmpeg" "$stage/bin/ffprobe"
cp COPYING.GPLv3 "$stage/LICENSE.txt"
{
  echo "FFmpeg $ffmpeg_version (commit $ffmpeg_commit) for macOS $macos_min or later, $(uname -m)."
  echo "Built by ClipWorld's scripts/ffmpeg-macos.sh on macOS $(sw_vers -productVersion), $(clang --version | head -1)."
  echo
  echo "Libraries built in:"
  for lib in $git_names; do echo "  $lib  $(pin "git.$lib.repo") at $(pin "git.$lib.commit")"; done
  for lib in $archive_names; do echo "  $lib  $(pin "archives.$lib.url")"; done
  echo
  echo "configure options:"
  printf '  %s\n' "${ffmpeg_options[@]}"
  echo
  echo "Free software under the GNU General Public License, version 3: see LICENSE.txt. The complete"
  echo "source code is $release-source.tar, attached to the same release as this file."
} > "$stage/BUILD.txt"
tar -cJf "$out/$name.tar.xz" -C "$work" "$name"
echo "Wrote $out/$name.tar.xz"
