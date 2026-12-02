# Accessibility

I want Usage Harbor to work for everyone who uses AI coding tools, including people who rely on a keyboard, a screen reader or reduced motion. This page says what is in place today, what is not done yet and how to tell me about a barrier.

## What is in place

Automated tests check these on every change:

- Text reaches a contrast ratio of at least 4.5:1, and controls and other parts of the interface at least 3:1, in both the light and dark appearance. That includes the see-through sidebar over a black or a white desktop.
- Neighboring chart colors differ in lightness, so they do not rely on hue alone.
- Every on and off setting is announced as a switch, and segmented controls work as radio groups, so arrow keys move the choice.
- Chart cells carry a label with their value, not a tooltip that only shows on hover.
- Transitions stay under 250 ms and stop when your system asks for reduced motion.
- Every view of the window is walked at full and at narrow width on Windows and Linux.

The app follows your system's light or dark appearance, and you can choose one yourself in the settings.

## Supported systems

- macOS on Apple Silicon and Intel
- Windows on x64 and Arm
- Ubuntu and Debian on x64 and Arm

## Known limitations

- The checks above are automated, and automated checks miss things.
- A full pass with VoiceOver, Narrator and Orca has not been done yet.
- The menu bar and tray menus come from the operating system, so they follow its own accessibility settings.

## Reporting a barrier

If something gets in your way, please open an [issue](https://github.com/Arittra-Bag/UsageHarbor/issues). Say what you were trying to do and what stopped you, and share your system and any assistive technology you use. I treat accessibility problems as bugs, not feature requests.
