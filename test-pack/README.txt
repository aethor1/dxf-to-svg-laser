LASER TEST PACK - Full Spectrum Retina Engrave 3
================================================

What this is
------------
Five small test files, all the same 8 x 5 inch drawing. We want to find out
how Retina Engrave imports them, so the converter can be set up the right way.

The drawing
-----------
Left side, should ENGRAVE (raster), shown in black:
  - a filled 1 in square
  - a filled 1 in circle
  - a filled 1 x 0.6 in rectangle (made from 4 separate lines in the DXF)
  - a zigzag line
  - the word "RASTER"
Right side, should be VECTOR (thin colored hairlines):
  - a small 1 in square
  - the word "VECTOR"
Around everything: a thin colored outline, 8 x 5 in (the cut line).

The files
---------
test1-image-red.pdf      Black parts are a picture (500 DPI). Vector lines are red.
test2-image-blue.pdf     Same as test1, but vector lines are blue.
test3-fill-red.pdf       Black parts are black vector shapes, not a picture. Vector lines are red.
test4-image-1000dpi.pdf  Same as test1, but the picture is 1000 DPI.
test5-all-vector.svg     Everything is a red hairline. Nothing is filled.
test-drawing.dxf         The original drawing, in case you want to compare.

How to test
-----------
Import each file into Retina Engrave one at a time. Do NOT run the laser
unless your teacher says it's OK. Looking at the screen is enough.

For every file, write down:
  1. Did it import at all? Any error message?
  2. Is the size right? The outline should be about 8 x 5 in
     (8.002 x 5.002 is normal, that's a tiny built-in margin).
  3. Does it show up as a raster (engrave) object, a vector (cut/score)
     object, or both?
  4. Are the black shapes in the right place, lined up inside the outline?

Specific questions:
  - test1 (red):  Do the red lines ALSO show up inside the raster/engrave
                  part, as well as being vector lines?
  - test2 (blue): Does blue avoid that problem? Do the blue lines show up as
                  vector only?
  - test3 (fill): Does Retina engrave the black filled shapes (square,
                  circle, rectangle), or does it only see them as vector
                  outlines? Separately: are the black zigzag and "RASTER"
                  text engraved, or treated as black cut/score lines?
  - test4 (1000 DPI): Any difference from test1? Slower, bigger, or
                  rejected?
  - test5 (SVG):  Does it come in at the right size (about 8 x 5 in)? Do the red
                  lines become vector cut lines?

Report back
-----------
Tell me which file worked best, meaning the black parts engrave, the colored
lines cut or score, and the size is right. Also send anything weird you saw.
A screenshot of the Retina screen for each file helps a lot.
