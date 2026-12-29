# Local Media Streaming

A private streaming site for the films and series already on your Windows PC. Add a folder, and you get posters, stories, resume, subtitles and stats in your browser. No account, no cloud, no npm packages.

Created by [Faysal Shahi](https://github.com/shahi).

Your films stay on your PC and are only ever read, never changed.

## Screenshots

The titles, artwork and names below are made up for this demo.

![Home](docs/screenshots/home.jpg)

| Movies | A film |
|---|---|
| ![Movies](docs/screenshots/movies.jpg) | ![Film page](docs/screenshots/film.jpg) |
| **Player** | **Series** |
| ![Player](docs/screenshots/player.jpg) | ![Series page](docs/screenshots/series.jpg) |
| **Documentaries** | **Light theme** |
| ![Documentaries](docs/screenshots/documentaries.jpg) | ![Light theme](docs/screenshots/light.jpg) |
| **Adding your folders** | |
| ![Settings with folders](docs/screenshots/add-folder.jpg) | |

## What you need
- Windows 10 or 11
- [Node.js](https://nodejs.org) 18 or newer and [FFmpeg](https://ffmpeg.org) (Setup installs both)
- Optional: Python with [ffsubsync](https://github.com/smacke/ffsubsync), to re-time downloaded subtitles
- Chrome or Edge

## Install
1. On this page click **Code → Download ZIP**.
2. Right-click the ZIP, choose **Properties**, tick **Unblock**, click OK. Then **Extract All** to a place where it can stay, for example `C:\LocalMediaStreaming`.
3. Double-click **Setup.bat** and follow the questions. It installs what is missing with `winget` and puts a **Local Media Streaming** shortcut on the desktop. Windows may ask you to allow an install.
4. Restart the PC once, so Windows notices the new programs.

If you prefer to install by hand:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Gyan.FFmpeg
winget install Python.Python.3.12
py -m pip install --user ffsubsync
```

Then double-click `Local Media Streaming.vbs`.

## First start
1. Double-click **Local Media Streaming** on the desktop. It starts a small server in the background and opens the site.
2. Click **Add a folder**, then **Add movie or series folder**, and pick the folder with your films. Add as many as you like, including folders on an external disk.
3. Wait while it reads your films. Posters appear one by one.

To stop it, double-click `Stop Local Media Streaming.vbs`. Leaving it running is fine.

## How to arrange your files
Nothing special is needed for films. Names like `Film Name (2019).mkv` or a folder per film give the best poster matches.

```
Movies\
  Film One (2019)\
    Film One (2019).mkv
    Film One (2019).srt
  Film Two (2021).mp4
  Show Name\
    Season 1\
      Show Name S01E01.mkv
      Show Name S01E02.mkv
    Season 2\
      ...
```

- A series needs folders named `Season 1`, `Season 2` and so on. Other folders inside it are listed as **Extras**.
- A **documentary folder** works differently: a sub-folder with one video is a documentary film, and a sub-folder with several videos is a documentary series.
- Rename or move a file inside a library folder and its watch progress starts again.

## External hard disk
Add a folder on the disk like any other folder. It appears while the disk is plugged in and hides when it is removed. The disk is recognised even if its drive letter changes. Progress is kept.

## English subtitles (automatic, optional)
1. Make a free account at [opensubtitles.com](https://www.opensubtitles.com), open **API consumers → New consumer**, and copy the API key.
2. In Local Media Streaming click the gear (top right), paste the key and save.

Films without English subtitles then get them downloaded. Series episodes are fetched when you play them. If one is a little off, use **CC → Timing** in the player.

## Features
- Resume where you stopped; a film counts as watched after 93%
- Posters, stories, cast and film-series collections, saved for offline use
- Your list, ratings, notes, own collections, up to 6 profiles
- Stats and Year in Review
- Seek-bar previews, Skip intro, sound track choice, clearer dialogue, sleep timer, subtitle styling
- "What to watch?" picker and filters
- Watch on a phone or TV on the same Wi-Fi

## Keyboard (in the player)
| Key | Action |
|---|---|
| Space / K | Play or pause |
| ← / → | Back or forward 10 s (Shift: 30 s) |
| ↑ / ↓ | Volume |
| 0–9 | Jump to 0%–90% |
| F | Full screen |
| M | Mute |
| C | Subtitles on or off |
| S | Skip intro |
| N | Next episode |
| Esc | Back to library |

Press `/` in the library to search.

## Phone or TV
Off by default. **Settings → Watch on a phone or TV**: choose a PIN, then open the address it shows on the other device. If Windows asks about Node.js, allow it on **private networks only**. The connection is not encrypted, so use it on your own home network, and never forward the port to the internet.

## Privacy
- Only film titles, years and IMDb ids are sent out, to look up posters and stories. You can switch this off in Settings.
- If you add an OpenSubtitles key, a fingerprint of the file is also sent to find matching subtitles.
- Watch history, settings, your API key and password are stored **unencrypted** in the `data` folder. Do not share or upload that folder.

## Moving to another PC, updating
Everything you made is in the `data` folder.
- **New PC:** install as above, then copy your old `data` folder into the new Local Media Streaming folder before starting. Folders that are in a different place on the new PC must be added again.
- **Update:** replace all files with the new version and keep your `data` folder.

## Problems
| Problem | What to try |
|---|---|
| The page does not open | Restart the PC, or open a terminal in this folder and run `node server.js` to see the error |
| No films appear | Check the folder under Settings. Video types: mp4, m4v, mkv, avi, mov, webm, wmv, flv, ts, mpg, mpeg, divx |
| A film will not play | Check that `ffmpeg -version` works in a new terminal |
| Wrong poster | Open the film, **Details → Wrong film? Fix it** |
| Port 8795 is taken | Create `config.json` with `{ "port": 8800 }` and change the address in `Local Media Streaming.vbs` |

## Limits
- Windows only.
- Files that are converted while playing may not play in Safari on an iPhone.

## Credits and legal
Posters and film details come from [Cinemeta](https://www.stremio.com), [Wikidata](https://www.wikidata.org), [Wikipedia](https://www.wikipedia.org) and [TVmaze](https://www.tvmaze.com). Subtitles come from [OpenSubtitles](https://www.opensubtitles.com). This project is not affiliated with any of them, and their content belongs to its owners.

Local Media Streaming plays files you already have. It does not download or share films. Use it only with films you have the right to watch.

## License
[MIT](LICENSE)
