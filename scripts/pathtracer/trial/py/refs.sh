#!/bin/sh
cd "$(dirname "$0")/.."
for s in cornell furnace_diffuse furnace_metal conductor_lit glass_lit sky_lit lamps_lit; do
  ./venv/bin/python py/gen.py mitsuba $s 64 1
  ./venv/bin/python py/gen.py mitsuba $s 4096 2
  ./venv/bin/python py/gen.py mitsuba $s 16384 3
done
echo DONE
