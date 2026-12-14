# Panel Review

A small web app for running an NSF-style mock review panel in a class.

Each student writes a one-page proposal summary in three parts: Overview, Intellectual Merit and Broader
Impacts. Students then review each other's summaries and give each one a rating on NSF's scale (Excellent,
Very Good, Good, Fair, Poor). For each proposal, one reviewer acts as the scribe and writes the panel
summary, while the other reviewers suggest edits as tracked changes. When the panel is done, each author sees
the final panel summary and the reviews, with reviewer names removed.

It is one Python file with no packages to install. All student work stays in one SQLite file on your own
computer. It runs on a Mac or a Linux server with Python 3.9 or newer.

It was written for a mock NSF panel in a graduate course at Syracuse University in Fall 2026.

**See it first:** the guide with screenshots, and a demo you can click through as the instructor or any
student, are at https://tengzhang48.github.io/panel-review/. The demo uses a made-up class and keeps
everything in your own browser.

## How a class uses it

You move the class through these steps on the Instructor screen:

1. **Submissions.** Each student writes their summary.
2. **Assign reviewers.** The app assigns reviewers, never the author or the author's teammates, and spreads
   the load evenly. You can adjust by hand and choose a scribe for each proposal.
3. **Reviews.** Reviewers write three parts and choose a rating. A reviewer sees the other reviews only
   after submitting their own.
4. **Panel.** The scribe edits the panel summary. The other reviewers suggest tracked changes, which the
   scribe accepts or rejects. Once the scribe finalizes it, the author can read the panel summary and the
   reviews.
5. **Closed.** Everything becomes read-only.

Details are under [Running the class](#running-the-class).

## Get the code

On this page, choose **Code › Download ZIP** and unzip it. Or, if you use git:

```
git clone https://github.com/tengzhang48/panel-review.git
```

## Run it on a Mac

Open Terminal and run:

```
cd panel-review
python3 --version          # 3.9 or newer. If macOS offers to install developer tools, accept.
python3 selftest.py        # about a minute; must end with ALL SERVER TESTS PASSED

python3 server.py init-admin --email you@school.edu --name "Your Name"   # prints your password
cp students.example.csv students.csv                                     # edit: name,email,team
python3 server.py import-users students.csv --out credentials.csv        # one password per student

caffeinate -i python3 server.py run     # caffeinate keeps the Mac awake while the server runs
```

`students.csv` has one row per student: `name,email,team`. The team column is optional.

Students can't reach `localhost`, so in a second Terminal window give the site a public HTTPS address with
Cloudflare's free `cloudflared` tool. Install it once, with Homebrew (`brew install cloudflared`) or by
downloading the macOS file from https://github.com/cloudflare/cloudflared/releases, then run:

```
cloudflared tunnel --url http://localhost:8080
```

It prints an address like `https://four-random-words.trycloudflare.com`. That is the link for students
(and for you).

- The site is up only while both windows run and the Mac is awake and online. Keep it plugged in with the
  lid open for as long as students are working, not just during class.
- The address changes every time you restart `cloudflared`, so post the new one when that happens.
- Anyone can find the address, but everything except the sign-in page needs an account.
- Traffic passes through Cloudflare's network. Quick tunnels are meant for temporary use; for a whole
  term, a Linux server is sturdier.

## Run it on a Linux server

```
sudo unzip panel-review.zip -d /opt && sudo chown -R $USER /opt/panel-review   # or git clone
cd /opt/panel-review
python3 server.py init-admin --email you@school.edu --name "Your Name"
python3 server.py import-users students.csv --out credentials.csv
```

1. Put `panel-review.service` in `/etc/systemd/system/`, replace `YOURUSER` with the account that owns the
   folder (not root), then `sudo systemctl daemon-reload && sudo systemctl enable --now panel-review`.
2. Use `Caddyfile.example` or `nginx.example.conf` to serve it on your hostname with HTTPS. The service
   listens only on 127.0.0.1:8080, so students reach it through the proxy. Open ports 80 and 443 only.

Quick test before HTTPS is set up: `python3 server.py run --host 0.0.0.0`, then http://SERVER-ADDRESS:8080
(plain HTTP, so use a test password), or keep the default and tunnel: `ssh -L 8080:localhost:8080 you@SERVER`.

Settings (environment variables): `PANEL_DB` database path (default `data/panel.db`), `PANEL_HOST`,
`PANEL_PORT`, `PANEL_COOKIE_SECURE=1` to force Secure cookies, `PANEL_ALLOWED_HOSTS` extra allowed
hostnames, comma separated.

## Accounts

Send each student their own email and password from `credentials.csv`, then delete the file. Students can
change their password under Account. Running the import again updates names and teams but never changes
passwords; `python3 server.py reset-password --email someone@school.edu` gives someone a new one and signs
them out. The optional `team` column keeps teammates from reviewing each other's proposals and lets a team
read the feedback on its proposal; you can also edit teams on the Instructor screen.

**Remove** on the class roster deletes that student's account. Their saved work stays. To add them back,
import them again; they get a new account.

## Running the class

Instructor screen, Stage row, in this order:

1. **Submissions open.** Students write their three parts. Close this stage before assigning, because
   reviewers can read a proposal as soon as it is assigned to them.
2. Press **Assign proposals without reviewers**. It never picks the author or the author's team and spreads
   the load evenly. Adjust any proposal by hand: add or remove reviewers, choose the scribe. **Reassign all**
   leaves alone any proposal that already has a submitted review.
3. **Reviews open.** Reviewers write three parts and a rating. Drafts are private, even from you. Other
   reviewers' reviews appear to a reviewer only after they submit their own.
4. **Panel open.** The scribe edits the summary directly; every save is kept as a version. Other reviewers
   suggest edits that show as tracked changes (insertions and deletions) for the scribe to accept or reject.
   The scribe finalizes; the server records the summary text as it stands at that moment. Only you can
   reopen. Authors then see the final summary and the reviews, with reviewer names removed. Download Word,
   Download text and Copy text are on the summary screen.
5. **Closed** makes everything read-only.

## Change the three parts

Open `static/app.js` and edit the `BLOCKS` list near the top. Titles and the review prompts can change
freely. Keep each `k` the same once people have saved work, or their text will look missing. Reload the page.

## Back up and clean up

```
python3 - <<'PY'
import sqlite3; s = sqlite3.connect('data/panel.db'); d = sqlite3.connect('data/backup.db'); s.backup(d)
PY
python3 server.py list-users
```

The database and password files are created readable by your account only. At the end of the term, copy
what you want to keep, then delete the `data` folder.

## Keep student data private

All student work, accounts and passwords live in the `data` folder on your computer. The page loads nothing
from other sites; the only outside service is the tunnel or proxy you choose so students can reach it.

If you keep your own copy of this code on GitHub, make that repository **private**. The included
`.gitignore` keeps `data/`, `students.csv` and `credentials.csv` out of git, but check `git status` before
every commit: none of those three should be listed.

## What the server enforces

Not just the page: who may write what (authors their own summary during Submissions; reviewers only for
proposals assigned to them; only the scribe edits and finalizes the summary, during the panel stage; only you
assign reviewers, set stages, reopen, remove accounts), who may read what (reviews hidden until you submit
yours; drafts private; reviewer identities removed for authors), input checks, login throttling, hashed
passwords (PBKDF2-SHA256), HttpOnly SameSite cookies, a strict content security policy.
`python3 selftest.py` runs 142 checks against a temporary copy on a free port and leaves your data alone.

## Not included

- Campus single sign-on. Accounts come from your CSV.
- Email. You send the passwords yourself.
- File upload. Summaries are pasted text.

## Troubleshooting

- **"Request origin not allowed"** after signing in: the proxy or tunnel is not passing the Host header,
  or the hostname differs. Start the server with `PANEL_ALLOWED_HOSTS=your.host.name`.
- **Signed in but sent back to the login page** over plain http: you set `PANEL_COOKIE_SECURE=1` without
  HTTPS. Use HTTPS or unset it.
- **Forgot password:** `reset-password` above.

## The website

The guide and demo are the `docs` folder, published with GitHub Pages (Settings › Pages › Deploy from a
branch › `main` › `/docs`).

- `docs/demo` runs the real `static/app.js` and `static/logic.js` with a made-up class. In place of the
  server, `docs/demo/demo-shim.js` applies the same read and write rules as `server.py` and keeps everything
  in the visitor's browser. If you change those rules in `server.py`, make the same change there.
- After changing anything in `static/`, run `python3 docs/build_demo.py` to update the demo, then
  `python3 docs/make_screenshots.py` to retake the screenshots (needs Google Chrome).

## License

MIT. See [LICENSE](LICENSE).
