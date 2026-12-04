# Daily Journal

A hotkey per journal type opens that journal's entry from any vault. If the entry doesn't exist yet, it's made first from a Markdown template, one that you or your agent keeps.

- **Daily** (**Command-Shift-J**, an open-book ribbon icon): today's entry.
- **Blog** (**Command-Shift-B**, a pencil ribbon icon): it asks for a title, then makes `YYYY-MM-DD-<slug>.md`.
- **Your own:** another type is a settings entry plus a template, with no code. Add it in Settings → Daily Journal, and bind its hotkey in Settings → Hotkeys.

Each type also has a command to open its template. No build step: `main.js` is the plugin. Tests: `node --test tests/daily-journal.test.js`. To ship a change, run the tests, copy `main.js` and `manifest.json` to `custom-plugins/daily-journal/`, and apply the kit again.

## Settings

The settings are a list of journal types (`journals` in `data.json`). Each has:

| Key | Daily default | Blog default | |
| --- | --- | --- | --- |
| `id` | `daily` | `blog` | Lowercase letters, digits and hyphens. The command is `open-<id>`; daily keeps `open-today`. |
| `command` | Open today's journal | New blog journal | The command's name. |
| `folder` | `journal` | `blog` | Where the entries go. A relative path is inside the vault you're in; a full path (`~/notes/journal`) shares one journal across all your vaults. |
| `template` | `journal/TEMPLATE.md` | `templates/blog-journal.md` | The Markdown file an entry is made from. A list of paths is tried in order, so a template can move without a gap. `examples/` has a start for each. |
| `templates` | none | none | The templates to choose from for a new entry: a list of files, or folders of them (below). |
| `chooser` | on | on | `false` never asks which template, and uses `template`. |
| `icon` | `book-open` | `pencil` | A ribbon icon, optional. |

Version 1.1's settings (one `journalFolder` and one `template`) become the daily type.

<!-- private-begin -->
On Dominik's Mac the kit sets the types to full paths in the Work-Journal vault (`obsidian/config/plugins/daily-journal.json`). The templates there are the Work Journal and Blog Journal agents' files: `templates/daily-journal.md` and `templates/blog-journal.md` (the daily one moved from `TEMPLATE.md` on 2026-11-17, through a two-path list so Command-Shift-J never had a gap).
<!-- private-end -->

## Choosing a template

When a hotkey is about to make a new entry, and there are two or more templates to make it from, it asks which: a list that filters as you type. Enter takes the highlighted one, the first to begin with. Escape or a click outside makes nothing, and opens nothing.

- **The list** is `templates`, in its own order. A file is offered as listed. A folder offers its `.md` files that have a `journal-template:` block, in file-name order, so a README there is never offered and a new template needs no settings change. A file listed before its folder keeps its place.
- **The default,** `template`, is first, unless the list names it somewhere else. The first row is the one Enter takes, so the list's order sets it.
- **The name shown** is the `name:` in the template's `journal-template:` block, or its file name. Two with the same name show their file names too, and their folders when those match as well.
- **A missing or unreadable one** is left out. If that's the default, the others are still offered, the first of them stands in for it, and a notice says what it was used for: the file name and folder, or the whole entry when nothing was asked.
- **Every template makes the same entry.** The file name, folder, day start and title prompt come from the default, so `filename`, `subfolder`, `dayStartsAt` and `prompt` in a chosen template have no effect. A choice can't make a second entry for a day, or file it somewhere else. The chosen template gives the text: its frontmatter, headings and placeholders.
- **Nothing is asked** when the entry exists, when there's only one template, or with `chooser: false`.
<!-- private-begin -->
- **The check:** `node plugins-src/daily-journal/check-templates.js --require daily --id template` says whether the listed templates are all there, each with its own `name:` and its own `template:` property, with no setting the default would override. It prints file names and settings, never what a template says. It's for a type that lists several (HYPHENATE Orch's condition, 2026-11-25: a re-render can't leave a dead row in the chooser); with one template there's nothing to check.

Dominik's words (2026-11-25, relayed by Work Journal): "Whenever I do a journal entry, I can decide which template I want to use". He tried eight that afternoon and kept one ("if you can just get the one template working really good, I'd be satisfied with that", relayed by Work Journal), so the daily type lists none and nothing is asked. A second template is a line of settings. A list and its order are Work Journal's.
<!-- private-end -->

## What a hotkey does

1. **The template:** it reads the type's default template. If the template says `prompt: title`, it asks for a title in a small window. Escape or an empty title makes nothing.
2. **The journal day:** it works out the day. Before the template's `dayStartsAt`, it's still the previous day. The default, midnight, starts a new entry when the date changes.
<!-- private-begin -->
   Keep it at midnight for Dominik: on 2026-11-15 at 00:42, when a 04:00 start reopened the previous day's entry, he said: "When I press the key binding, it doesn't create a new daily journal entry … I need that to be fixed."
<!-- private-end -->
3. **Creating the entry:** it looks for the entry anywhere under the type's folder, in subfolders too, up to four levels down. An existing entry is simply opened where it is, so there's one entry a day wherever it was filed. A missing one is made from the template you choose, or the only one, and created in the default template's `subfolder` (made if it's missing), or at the top of the folder when there's none. It never overwrites an entry, and never changes another one.
<!-- private-begin -->
   Dominik's words (2026-11-19, to Work Journal): "update the journal folder … to be arranged around months and weeks … You can just call it NOV, the three-letter abbreviation, and then -26. Inside November 2026, I want you to do week and then the first day of the week … send a request to the Obsidian developer to update the plugin to function in this fashion." Work Journal's template sets `subfolder: "{{thursday:MMM-YY|upper}}/Week-{{monday:DD}}-{{sunday:DD}}"`, so entries live in `journal/NOV-26/Week-16-22/2026-11-18.md`.
<!-- private-end -->
4. **When today's entry already exists** (for a type with one entry a day, without `prompt: title`), it asks, with a button for each day:

   ```
   Today is Wednesday, November 25
   Its entry is there. Open it, or start Thursday's?
                 [ Open Wednesday's ]  [ Create Thursday's ]
   ```

   - **Enter, Escape or a click outside** open today's entry. So does today's button, which comes first.
   - **Holding Enter** doesn't type into the entry it opens: that Enter's repeats, and a second press at once, are stopped until it's let go.
   - **Tomorrow's button** (a click, or Tab then Enter) creates tomorrow's entry, with the template chooser if there's a choice, and opens it. Its `{{previous}}` is today's entry, and its carry sections take today's open items. If tomorrow's entry is there already, the button says so and opens it.

   That's for the end of the day, or working past midnight.
<!-- private-begin -->
   Dominik picked Enter for today's on 2026-11-26 (Obsidian Orch's question tool), after a reflexive Enter on 11-25 made tomorrow's entry and he wrote his evening in it. Before 1.5.1, Enter said yes. His words of 2026-11-18: "Whenever I use the keybind for Command J, if I'm inside a day that already exists (there's already a journal made), it will ask me, 'Do you want to create the work journal for tomorrow?' in a text box, and I can say yes or no. Then it will function and create a day. That way, if I'm at the end of the day, or I'm working at midnight, or I don't know, some whatever nonsense, I can do something and then have the work journal be applied."
<!-- private-end -->
5. **Opening it:** if the file is in the vault you're in, it opens there, switching to its tab if one already shows it. Otherwise it opens in the registered vault that holds it most closely.

With no template, it uses a minimal one and says so. With no folder, it says where it looked and creates nothing.

## The template schema

The template is ordinary Markdown, and an agent can edit it freely.

```markdown
---
journal-template:
  name: "By title"                  # what the chooser shows; without it, the file name
  filename: "YYYY-MM-DD-{{slug}}"   # the entry's file name: moment tokens, plus {{slug}} or {{title}}
  subfolder: "{{thursday:MMM-YY|upper}}/Week-{{monday:DD}}-{{sunday:DD}}"   # optional: where a new entry goes
  prompt: title                     # ask for a title first
  dayStartsAt: "00:00"              # before this time, it's still yesterday's entry
date: "{{date}}"                    # any other frontmatter passes through, placeholders filled
---
# {{title}}

{{previous}}

## Planned
{{carry:Planned}}
```

| Placeholder | Becomes |
| --- | --- |
| `{{date}}`, `{{date:FORMAT}}` | the journal day (default `YYYY-MM-DD`; any moment format) |
| `{{time}}`, `{{time:FORMAT}}` | the time the entry is made (default `HH:mm`) |
| `{{yesterday}}`, `{{tomorrow}}` (`:FORMAT` too) | the calendar days either side |
| `{{title}}` | the title as typed (with `prompt: title`) |
| `{{slug}}` | the title as lowercase ASCII words joined by hyphens, cut at a word to at most 60 characters ("All code is slop except mine" becomes `all-code-is-slop-except-mine`) |
| `subfolder` (setting) | where a new entry goes, inside the type's folder: `{{date:FORMAT}}`, and the days of the entry's Monday-to-Sunday week, `{{monday:FORMAT}}`, `{{sunday:FORMAT}}` and `{{thursday:FORMAT}}`. The Thursday names the month a week straddling two months belongs to, the one with most of its days. `|upper` or `|lower` after a format changes its case. `"{{thursday:MMM-YY|upper}}/Week-{{monday:DD}}-{{sunday:DD}}"` gives `NOV-26/Week-16-22` |
| `{{previous}}` | `[[name]]` of the latest earlier entry: a file anywhere under the folder with the same shape of name, dated before this one |
| `{{carry:Heading}}` | the unchecked `- [ ]` items, with their indented lines, from that heading's section in the previous entry (the heading match ignores case) |

- The `journal-template:` block holds settings, and is stripped from the entry. A frontmatter that held only it disappears.
- In `filename`, `{{slug}}` and `{{title}}` are kept literally (their letters aren't read as date tokens). A title's `/ \ : * ? " < > |` are dropped there.
- A line holding only placeholders that come out empty (no previous entry, nothing to carry) is dropped, with one blank line beside it.
- An empty placeholder beside a separator (`·`, `•`, `–`, `—`) takes the separator with it. With no previous entry, `{{previous}} · [[OPEN-ITEMS]]` becomes `[[OPEN-ITEMS]]`.
- An unknown placeholder is left as written, so a typo shows.
