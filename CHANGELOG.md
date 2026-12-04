# Changes

Notes for each release, newest first, written by hand for the people using it. The heading format is fixed
(`## <version> – <date>`); a test keeps an entry for the current version.

## 2.0.14 – 2026-12-03

- **Installed for all users of the PC** (Program Files) from an MSI or the same in a setup.exe; installing and
  updating ask for admin rights (Windows asks). The update from 2.0.13 or older removes the old install for one user
  on the first start; recordings, settings, keys and the Python environment stay.
- **Updates are signed:** the app installs a new version only with a valid signature by the suite's key.
- A failed processing can be **run again from its message** (Zkusit znovu); when only the minutes failed, the
  message offers **Přegenerovat zápis…** with a model of your choice, and says when a cloud service has no credit
  left (the key is fine).

## 2.0.13 – 2026-12-03

- The bundled **uv and ffmpeg** (with ffmpeg's source and build scripts) are attached to every release, and each build
  takes them from the last release: a build deleted upstream no longer stops a release.
- Newer versions of them are proposed every week in a pull request (installer/deps.json).

## 2.0.12 – 2026-11-12

- **Calls are detected again.** After the Windows updates of 10 November the system no longer records which app uses
  the microphone, and recordingz started no recording at all. It now also asks the audio engine itself who records
  from the microphone, for Teams and for the other call apps.
- **A Teams call that nothing records is announced:** after 30 s the tray icon beeps and says so, and a click on the
  message starts the recording (it ends with the call). While you present, only the tray icon's tooltip says it.
- Going from one Teams meeting **straight to the next** ends the recording and starts a new one for the next meeting
  (before, one recording could run on over several meetings).
- A processing that runs **nothing on this PC** (a cloud transcript, cloud or no minutes) no longer waits for a running
  recording to end.

## 2.0.11 – 2026-11-04

- **The key entered in Nastavení → Klíče API wins** over a key in an environment variable (before, a stale
  `ELEVENLABS_API_KEY` kept being refused whatever key was entered on the page). A variable still works when no key
  is stored; when a service refuses a key that came from a variable, the failure bar names the variable.
- A recording without a transcript says what was recorded above the processing offer: **Nahráno:** Teams (or the
  other call app, on site, playback, an imported file), the length and the size of the audio and video on disk.

## 2.0.10 – 2026-11-02

- **Zkontrolovat aktualizace** in the window now gets an answer: the tray app of 2.0.7 did not notice the window's
  request and the check ended with "neodpověděla". Until 2.0.10 is installed, use *Check for updates* in the tray
  menu once.

## 2.0.7 – 2026-11-02

- **From one meeting straight to the next**: the recording of the first one now ends as soon as Teams opens the join
  screen of the next (Teams keeps the microphone across, so the call never looked ended and the next meeting was
  recorded into the first one). The next meeting gets its own recording, with its own title, once you join.
- The log file no longer loses lines: the screen capture and the app wrote over each other's lines.
- **A failed processing stays in sight**: a red bar above the Mluvčí, Přepis and Zápis tabs says what failed and
  when, also after the window is opened again, until a run succeeds or you hide it. When a cloud service refuses its
  API key, the bar says so and opens the settings (before, the error was only in the status line at the bottom).
- **Nápověda ▾** is now a menu: Nápověda, O aplikaci and **Zkontrolovat aktualizace**. The check asks the tray app
  (as its *Check for updates* does) and O aplikaci then says whether you are up to date or offers **Nainstalovat X**.

## 2.0.5 – 2026-10-16

- **Test mikrofonu** (tray and Nastavení) judges speech the way the recording does, by the loudness of each half second
  instead of the loudest click: it says "slyší řeč", "jen šum, žádná řeč" (room noise only – speak during the test)
  or "TICHO" (the microphone delivers nothing). The test takes 3 s.
- **Schůzka 1:1** with a cloud transcript: "doplnit mluvčí lokálně podle hlasových otisků" is ticked beforehand when
  the other side has no voice print yet (the local voices give them one) and left off when they have one (a minute of
  the graphics card saved, the minutes sooner). A line under it says which; a box you click stays as you set it.

## 2.0.3 – 2026-10-16

- **What's new** after an update: the review window shows these notes once, and Nápověda → "O aplikaci a co je
  nového" keeps the version and all releases.
- On-site recordings watch the microphone: when it hears no speech in the first 3 minutes, the app says so (is the
  laptop at the table, the microphone on?). After 10 minutes without speech it asks "Schůzka ještě běží?"; with
  no answer within 5 minutes the recording stops and is kept. The minutes are set in Nastavení → Nahrávání
  (0 = never ask).
- A recording without speech no longer gets a transcript invented from the meeting's title and participants: such
  replies are dropped, the transcript says "bez řeči" and no minutes are written for it.

## 2.0.2 – 2026-10-16

- A recording whose sound can no longer be written (full disk, lost network folder) now warns loudly at once and
  keeps warning; before, the tray looked fine and the sound piled up in memory until the recording ended.
- Starting a recording no longer freezes the tray icon while the devices open (slow on a network folder).
- Recovering recordings left by a crash goes on past a damaged one, and a too-short leftover deletes only its own
  sound files, not the whole folder.
- Updates: a stalled download stops after a minute instead of hanging, a broken or old installer is removed from
  the temp folder, and an update prompt that timed out is offered again (only "No" skips that version).
- Names, voice prints and transcripts are saved safely: a save during processing no longer loses the other one's
  change, and a file is never seen half-written. The settings file is written the same way by both apps.
- Renaming a recording that is being processed or recorded is refused, and a rename that fails half-way is undone.
- The review page's API takes only recording names (no paths), and an unexpected error is reported to the page
  instead of dropping the connection. A review server nobody opens stops on its own.
- Processing says the same on every tab (Mluvčí, Přepis, Zápis), in the words of the processing panel.
- The capture log is rotated at 5 MB, and the bundled ffmpeg is preferred to one found on PATH.
- The installer finds a running teamsrec 1.x capture app again and asks it to quit before the update (a typo in its
  path made it miss it).
- The documentation describes the installed suite (default folder `%USERPROFILE%\meetings`, the MSI, the wizard)
  instead of the early development setup.

## 2.0.1 – 2026-10-15

- The capture app's log now says what it took over from teamsrec 1.x on the first start (the settings and the
  registry values); before, those lines were lost because they came before the log was open.

## 2.0.0 – 2026-10-15

- **teamsrec is now recordingz.** The recording app, the transcription and the review window are one project with
  one version, built and released together from [drzdez/recordingz](https://github.com/drzdez/recordingz).
- The update from teamsrec 1.x keeps everything: the settings (`%APPDATA%\teamsrec\teamsrec.toml` is copied to
  `%APPDATA%\recordingz\recordingz.toml`), the recordings folder, the API keys stored on the settings page and the
  `TEAMSREC_*_API_KEY` variables. The program moves to `%LOCALAPPDATA%\Programs\recordingz`; on its first start the
  review window prepares a new Python environment in `%LOCALAPPDATA%\recordingz` (the old `%LOCALAPPDATA%\teamsrec`
  can then be deleted).
- The local review API refuses requests from other web pages, and processing runs one job at a time (from 1.1.9).
