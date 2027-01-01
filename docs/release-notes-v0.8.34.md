# Kerf v0.8.34

Test on scrap before you rely on this version. Nothing here has been run on a real machine yet, and the checks to run first are on [the v0.8.34 card](https://github.com/ToastedandTripping/kerf/blob/v0.8.34/docs/owner-cards/v0.8.34.md). That card replaces the v0.8.33 one, which was never run.

**In short**

1. Some older files and presets now burn or land differently. The first section covers kerf, the Material Test, pictures with a removed background, turned fills, group power, old preset files, where imports land and the arranging commands, so read it before you burn anything you made in an earlier version.
2. START and FRAME home the machine themselves when it needs it, and say so before you press.
3. Closing Kerf while a job runs asks first, and Stop and Close stops the machine before the window goes.
4. If a work origin you set may be gone, START waits until you have answered the question in the Machine panel. Kerf forgets a set origin when Kerf itself restarts.
5. A finished job makes a sound, and a job that ended badly makes a different one.
6. Kerf still can't know whether the beam is off, so look at the laser after every stop.

## What burns or lands differently

Kerf does not rewrite a file you have saved, so these changes show up when you open an old file and burn it. Look at Preview and try it on scrap first.

### Kerf has a side, and takes the full width

Each line layer now has a Kerf row with Outside, Inside and Off, and a box named "Kerf width (measured)". The box takes the full width of the cut. The old box took the distance each edge moved, which is half of that, and a minus number meant the inside.

A saved project cuts exactly where it did before, but the number you see is doubled. An old kerf of 0.08 now reads Outside with a width of 0.16. If the number you typed in an older version was already your measured width, your parts were being moved twice as far as they should, so type the measured width again. If you had halved it yourself, leave it alone.

Outside moves every edge of a shape outward, and that includes the holes inside it. Inside is for a layer that holds only holes or slots. A shape narrower than the kerf gets a warning in the console that says how it will come out, and a hole about as small as the kerf itself is not cut at all.

### The Material Test follows your Cut layer

Cut cells in the Material Test Grid now use the power mode and passes of your Cut layer, unless you pick another mode there. The border uses all of Cut: its power, speed, passes and mode. Before, the border always ran at full power and 200 mm/min, whatever Cut said. The window shows these numbers above its buttons before you send anything.

If there is no line layer named Cut, or Cut has a 0 in it, the border is left out and the window says why. Test pieces from before this version don't compare exactly with new ones.

Frame in that window now traces the border when the border is on, so the frame is the real outside of the test.

The boxes in the Material Test window now keep what you type, as the layer boxes do. If an entry was thrown away, Send, Frame and Copy wait so you can read the numbers first.

### Pictures with a removed background

A picture with Remove Bg ticked used to burn its removed background once you ticked Invert or changed Brightness, Contrast, Gamma or the power curve. The removed part now stays blank under every setting. See-through parts of a picture stay blank too, with two exceptions that burn them as before: Invert, and an old power curve that gives power to white. Look at Preview before you burn an older picture.

A very large picture can now be refused with the words "This picture makes too many moves for one job."

### Fills that are turned, or have a scan angle

A square-cornered rectangle on a Fill layer that had been turned could burn far outside its own outline. It now fills to its own edges, and the canvas tint shows the same area. A Scan Angle now slants the lines and leaves the shape where you drew it.

Curved shapes on a filling layer can burn a different area than before. That covers curves drawn with the pen or reshaped with the node tool, curves from SVG and PDF files, ovals inside a turned group, and text converted to paths. Look at Preview before you burn an old drawing that has any of these.

### A group's Power Scale now reaches the laser

Power Scale set on a group used to do nothing. It now lowers the power of everything in the group, so a saved project with a scaled group burns lighter than it did. Ungroup hands the group's scale to each part, so the scale isn't lost when you ungroup.

Shapes in one filled group can't each burn at their own power. If their Power Scale values differ, the whole group burns at the power of its first shape, and the console now warns you.

### Old preset files

Preset files saved by versions before 0.8.6 hold speeds in mm per second. Imported as they are, they run 60 times too slow, which can set the material alight. Import in Materials now asks before it adds anything from such a file and offers to correct the speeds. It knows an old file by Kerf's own presets in it. If yours holds only presets you made, check every speed by hand. Import also asks about a file whose speeds were multiplied by 60. Any speed under 60 or over 36000 mm/min is named before it is added.

Presets you imported from an old file before this version are not repaired. Check their speeds by hand.

### Where an import lands

A drawing whose page is the size of your bed, within 2 mm and either way up, lands as drawn. Any other SVG, DXF or PDF page is centred on the bed, and so is a picture. Before, a small drawing landed at its own place on its page, and a picture landed 10 mm in from the corner. The import window has a "Lands" row with both choices and the reason for the one it picked.

Kerf compares the page with the bed on screen and with the last bed it read from your machine. If it has never read one, it has only the bed on screen to go by, and the window says so when it centres the drawing.

SVG sizes are read more strictly too. A file with no viewBox now counts one unit as one pixel, and a turned or scaled rounded rectangle keeps its corners, so some files come in at a different size or shape than before. Numbers packed together without spaces in an SVG are now read right, which can move or reshape a drawing.

Stamps and form fields in a PDF now land where the PDF shows them.

### DXF files

Kerf now reads ellipses, splines and blocks in a DXF. A file that used to come in with parts missing can come in whole, and it can land in a different place because more of it is counted.

### Arranging and the order of cuts

In a Circular Array the original now sits on the ring with its copies. Flip, Rotate 90 and Grid Array now treat everything you selected as one design, and ungrouping a turned group leaves its parts where they were.

Bring Forward and Send Backward now move every selected part. The order of shapes can change the order they are cut in, so generate again and look at Preview after you use them. The console now also warns when an outline is cut before a shape inside it on a later layer, because a piece that has come free can move.

Union, Difference and Offset now refuse a shape they can't use and say why in the console. Before, Union and Difference could delete that shape, and Offset skipped it without a word.

## START homes the machine first

If the machine homes and hasn't been homed since it was connected or last stopped, START and FRAME now home it before the job. The line above START says so before you press: "START and FRAME home the machine first. The head goes to its corner, then the job runs." While it homes, the job bar says "Homing first", and you can press STOP the whole time. Send and Frame in the Material Test window do the same.

After most STOPs and PAUSEs you no longer have to press Home, because the next START or FRAME does it. You still do if you had set a work origin, or if you stopped the machine while it was homing.

Kerf homes out of a locked machine only when its own reset caused the lock. After a limit switch, a failed homing or any alarm Kerf didn't cause, START stays off and says "The machine is locked. Check it, then press Home in the Machine panel."

If homing fails, nothing of the job is sent and the line above START says why. If you stop it yourself, the job isn't sent either, and the job bar says "Stopped. Check the laser."

If Kerf finds in the middle of a job that the machine has lost its home position, it sends no more of the job and the console says "The machine lost its home position, so Kerf stopped the job. Check it, then press Home." If the controller restarts while Kerf waits for an answer, the job ends too and the console says the machine was reset.

On a machine with homing switched off ($22=0), START runs as before and never homes.

## Closing Kerf during a job

The window's close button now asks: "A job is running. Stop it and close Kerf?" Keep Running leaves everything as it is. Stop and Close sends the stop, waits for the machine to confirm it and then closes. If the stop can't be confirmed, Kerf stays open and tells you to press the machine's emergency stop.

Quit from the Kerf menu and Cmd+Q ask the same question.

Quit from the Dock, logging out and shutting down don't ask. On those, Kerf tries to send one stop on its way out if a job or a move may still be going. If Kerf crashes or you force it to quit, it sends nothing, so go to the machine.

## A work origin that may be gone

A stop resets the controller, and that can clear a work origin without a word. Homing can also move the zero an origin was measured from. Kerf now remembers that you set an origin, and START and FRAME wait when it may no longer hold. The line above START says "Your work origin may be gone. In the Machine panel, set it again or use the bed corner."

The Machine panel then asks what to do. After a stop, press Home first, because the answers stay off while the machine is locked. Set It Again puts the origin where the laser is now. Use the Bed Corner clears it, so the job burns where it is drawn on the bed, unless an origin is also stored in the controller itself (G54). The panel shows its numbers if so. START stays off until you have answered.

On a machine that homes, Set Origin now waits until it has been homed. An origin can still be older than the last homing if it was typed in the console or is stored in the controller. Kerf asks about that one in the same way, because Home can move the zero it was measured from.

Kerf keeps this memory only while it is open. If you quit Kerf and open it again, it no longer knows that an origin was set, so check the origin yourself before the first job.

START and FRAME also count the work origin when they judge whether a job fits the bed. That includes an origin stored in the controller (G54), which Clear offset does not remove.

## FRAME

FRAME now traces the part of the job that burns. Where the head also runs past that box with the laser off, as it does on fills and pictures, Kerf says how far.

## STOP, PAUSE and the end of a job

- PAUSE and RESUME act once for each full press. A held key or a second key pressed during the press can no longer pause a job and then start it again.
- A button you clicked with the mouse no longer keeps the keyboard, so Space can't press it a second time by accident. STOP is no different: after you click it, Space does not press it again. Use Cmd and the full stop key, or Shift+Esc.
- A job that ends in an alarm, a stop or a lost connection now says which. After an alarm the console reads "the controller reported an alarm. Check that the laser is off, then Home or Unlock."
- The status bar says "Job running" for the length of a job and takes the colour of the machine's state. If the machine has to home first, it says "Homing first" until that is done. If the machine was locked, as it can be after a STOP, it says "Alarm" until the head is home, and the job bar says "Homing first". A FRAME reads "Framing" and a material test reads "Material test running". After a job it waits for a fresh report from the machine before it says Ready.
- A job with text whose font won't load is refused, where it used to run without the text.
- When a job ends, Kerf plays two rising notes if it finished and three low notes if you should go and look at the machine. Your own STOP is silent. The switch is "Sound when a job ends" in Tools > Preferences, with a Play button for each sound.

## The Machine panel and Machine Settings

- Fire, Home and Set Origin wait while the machine is moving, and a line under them says why a button can't be used.
- In an alarm, the box in the Machine panel says the machine is locked, with the alarm's number if Kerf saw one. It gives a cause only when it knows it.
- The power scale ($30) is read from the machine again whenever its settings are read, and the box that shows it can't be typed into while connected. If the machine sends no usable value, START waits and the panel offers Read $30 Again.
- With the machine connected, opening a project saved for a different bed or origin clears the bed confirmation. START and FRAME then wait until you have checked Origin and confirmed the bed size.
- If you change the bed size in Preferences, confirm it again in the Machine panel. START waits until you do.
- Machine Settings sends nothing while a job runs. After a job or a STOP it shows its last values as old until you press Refresh. A value you type is sent only when you press Enter.
- During a job that is sent line by line, the position is dimmed and headed "Position before the job".

## Importing

- Several files dropped at once now open one window after another, and each title says which file it is. Skip file passes over one, and Skip the rest drops the others.
- A file Kerf can't read says so by name. Before, some failed without a word.
- A PDF page comes in the right way up, turned and cropped as the PDF says. Lines from a PDF go to Score, and the window names the layer with its power and speed.
- A picture starts on the first layer that fills. On a line layer the window warns that the whole picture burns at that layer's power.
- The trace box in the picture window is "Open trace dialog after import", and it now stays in view on a short screen.
- After a trace the picture stays where it was. If it is still on a layer the job burns, a line on the canvas says so and offers Hide the picture or Leave it.
- A trace you cancel stops for real. A picture that changed while it was being traced adds nothing.
- A crafted CSV file can no longer hang Variable Text.

## Layers and the side panel

- A layer shows only the settings that reach the laser. Min Pwr, Dither and Curve appear only on a layer that holds a picture.
- When perforation is on, the tab boxes fade and say that tabs are ignored.
- Air Assist and Lock are shown as off, with the line "Air Assist and Lock do nothing yet. Kerf won't turn the air pump on."
- The Priority box in Properties is gone, because the number in it never reached the cut. Projects keep the number they had.
- The list of shapes is at the bottom of the layer panel, closed until you open it.
- Properties has a new layout with position and size at the top, and Tab moves from one box to the next inside it.
- A minus can now be typed in Properties for X, Y, the angle, Brightness and Contrast. Before, it was dropped, so -20 in Brightness became 20.
- QR codes come in as one group. The QR window warns when the active layer would only draw outlines.
- Nesting checks its numbers, and says when something didn't fit.

## On the canvas and in the menus

- Two fingers on the trackpad now move the view, and a pinch zooms. Cmd with a scroll zooms as well. "Scrolling on the bed" in Tools > Preferences switches back to the old way.
- Snap to Grid takes both corners of a new shape.
- While you draw with the pen, Backspace and Cmd+Z take back the last point.
- A menu command that needs a selection is dimmed and says what it needs, such as "Select a shape".
- Long menus scroll on a short screen. With one menu open, pointing at another title opens that one.
- Help > Find a Command opens the command palette, which can now open Trace Image.
- Grid and Snap in the status bar are buttons.
- A grid size or bed size that no one could mean is refused in Preferences. Before, a tiny grid could freeze the window.

## Your work and the window

- Work you drop with Don't Save is kept for a week and is not offered again at the next launch. File > Open Unsaved Copy opens the most recent one.
- Work restored after a crash counts as unsaved until you save it.
- The window is sized to fit the screen it opens on, so STOP is not left below the edge of a small laptop screen. It comes back at the size and place you left it.
- The window in Tools > Preferences is now titled Preferences.
- When a connection fails or a line gets no answer, Kerf writes a record of the recent traffic to a file on this computer. Nothing is sent anywhere.

## What Kerf still can't do

- **Kerf can't know whether the beam is off.** It can only report what it sent and what the controller answered. No line about homing, stopping or closing says anything about the beam. Look at the laser, and keep the machine's emergency stop in reach.
- Kerf forgets a set work origin when Kerf restarts. It remembers it through a reconnect.
- Quit from the Dock, a log out and a shut down close Kerf without asking. The stop Kerf sends on the way out has a few seconds to go through and can't report back. A crash or a force quit sends no stop at all.
- PAUSE still stops the job, and a paused job can't be resumed.
- The Mac's own Open and Save windows are not Kerf's, and STOP has not been tested under them. Don't open one while the machine is running.
- The controller can sometimes stop answering in the middle of a job. That fault is still open, and the new record file is there to catch it. If it happens, press STOP and look at the laser.
- A hole about as small as the kerf is not cut on Inside. The console warns about it.
- Lead-in on a closed shape always starts outside it. Around a hole that is the piece you keep, so it burns there.
- On a machine with homing switched off, jogging stays off, because Kerf can't tell where the bed ends.
- Hidden layers in a PDF, and artwork clipped inside it, still come in.
- The end sound does not play for FRAME.
