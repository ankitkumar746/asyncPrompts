# The Mac app

Your cards over whatever app you are in: a small tab at the edge of the screen shows
how many wait for you, and opens them. It is built on your own Mac from `desktop/`
(Swift, no dependencies) and talks only to the hub on this Mac.

## Install, update, remove

```bash
npm run desktop          # builds it, puts it in ~/Applications and opens it
npm run desktop          # the same again after a git pull
npm run desktop:remove   # deletes the app and its own storage, not your cards
```

It needs macOS 26 or later and Apple's command line tools with Swift 6.2 or later
(`xcode-select --install`); no Xcode and no Apple account. Build asyncPrompts first
and register it with Claude Code ([Setup](../README.md#setup-claude-code)).

After an update of asyncPrompts, start one new Claude Code session: its first
asyncPrompts call replaces the running hub, which may be too old for the app.

## Use

There is nothing to connect. The app shows every project the web page lists, as soon
as a Claude Code session with asyncPrompts runs. Answer here or there: both show the
same cards.

| To                            | Do                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------ |
| Open or close it              | click the tab at the edge of the screen, or press ⌃⌥Space                      |
| Move the tab                  | drag it along any edge of the screen; it stays there                           |
| Go to another project         | the folder menu in the bar                                                     |
| See cards from every project  | **All** in the bar, with P1, P2 or P3: with none of them it shows nothing      |
| Put a card aside              | **Later** on the card; it leaves every list and count but **Later** in the bar |
| Bring it back                 | **Later** in the bar, then **Bring back** on the card, or answer it            |
| See what you can close        | **Review** in the bar: the cards Claude wants to close, if you agree           |
| Go to the next or last card   | in the stack: arrow keys, or swipe with two fingers                            |
| Pick an option                | in the stack: its number                                                       |
| Change an answer              | "Change" beside "You picked: …"                                                |
| Make a card bigger, and back  | double-click its heading or its edge, or the arrows at its upper right; or Esc |
| Get more room for a big card  | **Hide options** above its options; the note and **Send** stay                 |
| Answer beside a big card      | the icon left of the arrows, for every big card; again puts it below           |
| Enlarge a picture, and back   | double-click it                                                                |
| Zoom an enlarged picture      | swipe up or down with two fingers, at the pointer; drag to move it             |
| Send                          | ⌘Return                                                                        |
| Send a picture                | paste it (⌘V) where you write; × takes it out, a click shows it large          |
| Tell Claude something new     | "Message Claude" on the line at the bottom, or press /                         |
| See what Claude answered      | the arrow in that bar, or ↑ while nothing is written                           |
| See every card in one list    | **All cards** in the bar; click a card to open it, its heading to fold it      |
| See what Claude works on      | the hourglass at the left edge; the tick shows resolved cards                  |
| See if Claude has your answer | open the card there: "Waiting", "Sent" or "Delivered"                          |
| Load the cards again          | ⌘R                                                                             |
| Go back, or back to your work | Esc                                                                            |
| Turn the cards light or dark  | the sun or moon in the bar; right-click the tab for **Match the Mac**          |
| Open it when you log in       | right-click the tab                                                            |
| Show the tab in screenshots   | right-click the tab; recordings and shared screens show it then too            |
| Quit                          | right-click the tab; open it again from `~/Applications`                       |

Screenshots, recordings and shared screens leave the tab out until you turn that on; you
still see it. The open cards are in them like any other window. macOS decides what a
capture leaves out, so try it once with the program you share your screen with.

What you write is kept until you send it or the card is closed, also when you close the
window or quit. The window also opens again where you left it: the same card, its details
open, scrolled to the same line. That lasts until you quit.

While Claude is busy your answer waits; **Deliver now** on the card sends it, and every
other answer that waits in that project, at once. If the window that asked is closed,
**Send to open window** gives the card and your answer to the Claude session you used last
in that folder. Neither happens by itself.

A card you put aside stays there when Claude writes on it. With **All** on, **Later** has
those of every project.

With **All** on, each card names its project, and your answer goes there. "Message Claude"
goes to the project of the card in front.

"Message Claude" also says whether a Claude session in that folder hears you: a green dot
when it does, an amber one while it is busy (it gets your message when it finishes), and
"Claude isn’t listening" when [live delivery](../README.md#setup-claude-code) is off.
With several sessions open, the bar names the one that gets the message; click its name
to pick another.

Only on the web page: Summarize, renaming and pinning, sorting and removing projects,
diagrams, usage and cost.

## What it may do

macOS holds the app to this (its App Sandbox, set in `scripts/desktop.ts`):

- **Connect to the hub's private socket.** Not to the network: it can't reach the internet.
- **See that something changed in the data folder,** by name. It can't open the files in it.
- **Read a file you hand it,** such as a picture you copied in Finder and paste. Only to read,
  and no other file.

It asks for no Accessibility, Screen Recording or Full Disk Access. Links open in your
browser, and only `http` and `https` ones. Unsent answers are saved in the app's own
storage, `~/Library/Containers/io.github.ankitkumar746.asyncprompts`.

A pasted picture is made smaller in the app if it is large. One in a format Claude can't read
(TIFF, HEIC, BMP) is first turned into a PNG or JPEG by `sips`, a program that comes with macOS and
runs under the same limits.

**Why there is no download:** the first two permissions name your own data folder, so the app
is built for your Mac. That also means no paid Apple certificate is needed: macOS
doesn't question an app that was built on the same Mac.

## If something is wrong

`npm run doctor` says whether the installed app is older than its last change.

| You see                                                  | Do                                                                                                    |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| "Starts with your next Claude Code session"              | The hub is not running. Start a Claude Code session that uses asyncPrompts                            |
| "Restart your Claude Code sessions to finish the update" | The hub is older than the app. Build (`npm run build`), then start a new session                      |
| "Update: run npm run desktop"                            | The app is older than the hub                                                                         |
| "1 card can't be shown here"                             | Click that line to answer on the web page. If the app is out of date, `npm run desktop` may help      |
| "Open when you log in" opens System Settings             | macOS did not let the app add itself. Add it there with **+**                                         |
| ⌃⌥Space does nothing                                     | Another app has that shortcut. Click the tab instead                                                  |
| It shows no cards, but the page does                     | You set `ASYNC_PROMPTS_HOME`. Set it in the terminal where you run `npm run desktop`, and do so again |
