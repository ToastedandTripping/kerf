# Kerf v0.8.33

Test on scrap before you rely on this version. Nothing here has been run on a real machine yet, and the checks to run first are in `docs/owner-cards/v0.8.33.md`.

**In short**

1. Check your older projects and presets before you burn. Speeds may be 60 times too high, and passes, line spacing and other numbers may not be what you typed.
2. One click on STOP works under any of Kerf's own windows, there are two STOP keys, and Kerf tells you whether the controller confirmed it.
3. Layer numbers now stay as you typed them, the preset you pick is the one you get, and File > New keeps your bed, origin and speeds.
4. An imported SVG or DXF goes onto layers by group, and you see what will be cut, scored or burned solid before you accept.
5. Kerf still can't know whether the beam is off, so look at the laser after every stop.

## Check your older projects and presets before you burn them

Two faults in older versions could leave wrong numbers in a project or a preset. This release fixes both, but it does not change what you have already saved.

### Speeds 60 times too high

In versions 0.8.6 to 0.8.32, File > New multiplied the layer speeds and the built-in material presets by 60. Doing it several times without restarting Kerf multiplied them again each time. A project saved after that still holds the high speeds, and this release does not change them for you.

**How to check.** Open the project and look at the speed of each layer. A new project normally starts with Engrave at 6000 mm/min, Score at 3000, and Cut and the three custom layers at 1200. If Cut says 72000, that is 60 times too high. Kerf now opens the console and warns you when a speed is above 36000. A multiplied speed at or below 36000 gets no warning, so compare the slow ones with what you meant to set.

**How to correct it.** Type in the speed you meant. **If you raised the power or added passes to make up for the high speed, put those back first.** The machine was running at its own top speed, so power that worked then can be far too much at the right speed, and could set the wood alight. Try the corrected settings on scrap.

Presets you saved yourself from one of those projects can hold the high speed too.

### Numbers that weren't what you typed

Up to and including 0.8.32, the boxes for a layer's settings changed the number while you were still typing.

- Clearing Passes and typing 3 gave **13 passes**.
- Clearing Interval, the spacing between engraving lines, and typing 0.08 gave **about 0.01**. That is about eight times as many lines, so far more heat.
- Clearing Speed and typing 600 could give 1600.
- A kerf of -0.08 could be stored as +0.08, which moves the cut to the wrong side of the line.

The box did show the wrong number, but it was easy to miss.

**How to check.** Open each project and each preset you made, and read passes, interval, speed and kerf against what you meant. Look hardest at any preset you saved from a layer you had typed into.

**Two presets with the same name.** If you had two presets both called "Cut", picking the second from a layer's Preset menu applied the first. If you have presets that share a name, check the layers where you used them.

**Undo.** Changing a layer's settings could not be undone. Pressing Cmd+Z after such a change took away the last thing you had drawn or done instead. If you used it that way, check that no shape is missing from the project.

## File > New keeps your machine's setup

New used to flip the origin to bottom-left and reset the bed to 500 x 300 mm. It now keeps the bed size, the origin and the start corner you had, and your own saved presets. If you had got used to the old flip, check where a new job lands before you burn it.

New keeps what the open project had. If you open a file saved with a different bed or origin and then choose New, that file's setup carries over.

## Layer numbers, presets and undo

- A number box keeps what you type. It is stored once, when you press Enter, leave the box or click somewhere else. Esc puts the old number back.
- A speed or a number of passes below 1 is refused, and so is an interval of zero or less. The old number stays, and a line beside the box says why.
- Speed and passes take whole numbers. If you type 1.200, Kerf refuses it instead of guessing.
- If what you typed was thrown away and you go straight to START, Kerf holds that press once and tells you which number it still has. Check it, then press START again.
- The preset you pick is the one that is applied. Two presets with one name are shown with their material, or their numbers, so you can tell them apart.
- The Preset menu says "Custom" when the layer no longer matches a preset.
- Each change to a layer's settings can be undone on its own with Cmd+Z, without touching your drawing. One drag of a slider is one step.

## STOP

- One click on STOP now works while any of Kerf's own windows is open. Before, the first click only closed the window.
- On a Mac, one click on STOP now also works when another app is in front of Kerf. So does PAUSE. This is new, and only the check on a real Mac can prove it. That check has not been done yet.
- Everything else in Kerf needs a second click when another app is in front. The first click only brings Kerf forward, so it can't start a job or move the head by accident.
- There are two STOP keys: Cmd and the full stop key (Ctrl on Linux), and Shift+Esc.
- The bar at the bottom of the side panel now tells you what became of a stop. "Stopped. Check the laser." means the controller confirmed a reset. "Press the machine's emergency stop now." means Kerf couldn't confirm it.
- If Kerf itself crashes, the crash screen has its own STOP.
- The buttons in that bar no longer change size or move when a job starts or stops.
- PAUSE still stops the job, and a paused job can't be resumed.

A stop resets the controller, so home the machine before you carry on.

## Connecting again

A disconnect that was still finishing could close the connection you had just made. A new connection now waits for the old one to close, and tells you what to do if that takes longer than ten seconds.

Disconnect also resets the controller first when Kerf isn't sure that the laser was last told to be off. The console then says "Emergency stop initiated", which is normal.

## Importing SVG and DXF

- An import now starts on layers by group. Each group in the file gets its own row with a starting layer, and usually the reason for it. You can change any row before you accept.
- In an SVG, a group named exactly "cut" starts on Cut, if it is outlines. Filled shapes start on Engrave. Other outlines start on Score, whatever their colour. Before, a red outline could land on Engrave.
- If Score or Engrave is switched off or set up differently, Kerf asks you to choose a layer instead of guessing.
- The window says how big the drawing is, how many shapes go to each layer and how many will burn solid.
- A DXF now opens this window too. It used to go straight onto the active layer. A DXF doesn't say which shapes are filled, so a layer named "engrave" starts on Score.
- Page backgrounds, white shapes and hidden shapes are set aside or left out, and the window says so.
- When the import finishes, the whole drawing is in view.
- Import windows for SVG, DXF, images and PDFs won't open while the machine is running, and an open one closes when a job starts.

## On the canvas

- Shapes are drawn in the colour of their layer, not the colour in the file: engraving red, scores green, cuts blue. Your file's own colours are kept, and Export SVG still writes them.
- A light fill shows what will burn solid. Where Kerf can't draw that truthfully it shows only the outline, so use Preview for the full answer.
- Outlines stay thin at every zoom.
- A shape moves only when you really drag it. It stays where you let go, even outside the canvas, and Esc puts it back.
- Shapes line up with their neighbours only when they are close. Hold Cmd (Ctrl on Linux) while dragging to turn that off.
- A sideways swipe on the trackpad no longer zooms.
- The rulers now start at the bed's corner. Before, they read about 6 mm off at normal zoom, so check any position you set by reading them.
- A rectangle or ellipse drawn completely flat, with no width or no height, is dropped. Before, it stayed in the drawing and would have been cut as a line. Older projects may still hold one.

## Smaller things

- The Position tool, which moves the head to a spot you click, now moves when you let go of the button. Drag away before you let go and nothing moves.
- If a double click closes a window, its second click no longer presses whatever was behind it. Before, that could be Fire, Home or a jog arrow.
- The Welcome Guide opens over your work, and only when the laser is disconnected.
- You can select and copy the console's text, or press Copy all.

## What Kerf still can't do

- **Kerf can't know whether the beam is off.** It can only report what it sent and what the controller answered. Look at the laser, and keep the machine's emergency stop in reach.
- **If you want the laser to stop, press STOP, not PAUSE.** PAUSE turns into RESUME when the machine goes into hold. If you hold the space bar on PAUSE just as that happens and press another key before you let go, the cut can start again. It is rare and was found by reading the code. In 0.8.32 a mouse click could do the same.
- The Material Test window still has the old number boxes, which change a number while you type, and it burns material. Read every number back before you send a test from it.
- The Mac's own Open and Save windows are not Kerf's, and STOP has not been tested under them. Don't open one while the machine is running.
- The controller can sometimes stop answering in the middle of a job, just after the laser is switched on or off. That fault is still open. If it happens, press STOP and look at the laser.
- A plain rectangle that has been turned burns the wrong area on a layer set to Fill. A scan angle can also turn the burned shape. Neither is new, and both were found by reading the code. Look at Preview before you burn one.
