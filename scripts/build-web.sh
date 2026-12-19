#!/bin/sh
# Builds the public site for findvyb.com/devicelab (run by Vercel, see vercel.json).
set -e
rm -rf out && mkdir -p out/devicelab
cp helper/ui/index.html helper/ui/inject.js helper/ui/room.js out/devicelab/
cp web/watch.html web/room.html web/og.png out/devicelab/
cp -r templates out/devicelab/templates
