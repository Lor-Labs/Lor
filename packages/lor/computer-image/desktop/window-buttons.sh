#!/bin/bash
# Lor's window frame: Orchis's light title bar with round red, yellow and
# green buttons, drawn here at image build so no pictures live in the repo.
set -e
src=/usr/share/themes/Orchis-Light/xfwm4
out=/usr/share/themes/Lor/xfwm4
mkdir -p "$out"
cp "$src"/* "$out"/
draw() { # file, title state (active|inactive), colour
  convert "$src/title-1-$2.png" -crop 1x34+0+0 +repage -scale '22x34!' \
    -fill "$3" -stroke 'rgba(0,0,0,0.14)' -strokewidth 1 \
    -draw 'circle 11,17 11,23' "$out/$1.png"
}
button() { # name, colour, hover colour, pressed colour
  draw "$1-active" active "$2"
  draw "$1-prelight" active "$3"
  draw "$1-pressed" active "$4"
  draw "$1-inactive" inactive '#d4d4d8'
}
button close '#ff5f57' '#f04a41' '#c93a33'
button hide '#febc2e' '#eda91b' '#c58a10'
button maximize '#28c840' '#1fb236' '#178f2a'
button maximize-toggled '#28c840' '#1fb236' '#178f2a'
sed -i 's/^button_offset=.*/button_offset=8/' "$out/themerc"
