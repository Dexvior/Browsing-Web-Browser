# Setting up Browsing accounts (Supabase)

You do this once. No terminal needed.

## 1. Create the project
1. Go to https://supabase.com, sign in and click **New project**.
2. Pick a name, a strong database password (save it somewhere safe) and a region close to your users.
3. Wait a minute or two until the project finishes setting up.

## 2. Create the tables
1. In the left menu open **SQL Editor** and click **New query**.
2. Open `supabase/setup.sql` from this folder, copy everything, paste it in and click **Run**.
3. You should see "Success. No rows returned". You can run it again any time; it will not break anything.

## 3. Sign-up emails (important)
Open **Authentication** in the left menu.

* **Sign In / Providers -> Email**: keep Email switched on. Set the minimum password length to **8**.
* **Confirm email**:
  * Easiest: switch **Confirm email OFF**. People are signed in straight after creating an account.
  * Safer: leave it ON. Then open **Emails -> Templates** and replace the body of both **Confirm signup** and **Reset password** with the text below, so the email shows a code that people type into Browsing:

```
<h2>Your Browsing code</h2>
<p>Enter this code in Browsing: <b>{{ .Token }}</b></p>
<p>If you did not ask for this, you can ignore this email.</p>
```

* **URL Configuration**: the Site URL can be anything (for example `https://example.com`). Browsing does not use links in emails.

Heads up: Supabase's built-in email sender only sends a few emails per hour. Before you invite lots of people, add your own email service under **Project Settings -> Authentication -> SMTP Settings** (Resend, Brevo, Postmark and similar all have free plans).

## 4. Connect Browsing to the project
1. Open **Project Settings -> API** (or **API Keys**).
2. Copy the **Project URL** (looks like `https://abcdxyz.supabase.co`).
3. Copy the **anon public** key (a long text starting with `eyJ`) **or** the **publishable** key (starts with `sb_publishable_`). Either works.
4. Open `supabase.json` in this folder and paste them in:

```
{
  "url": "https://abcdxyz.supabase.co",
  "anonKey": "paste-the-public-key-here"
}
```

5. Upload `supabase.json` to GitHub like your other files. The next release will include accounts.

**Never** paste the `service_role` or "secret" key anywhere in Browsing. The public key is safe to ship because the rules from `setup.sql` decide what it can do.

## 5. Try it
Run the app, click the person icon in the toolbar, create an account, and fill in your profile. Create a second account (use a different email) to test friend requests.

## Good to know
* Profile pictures, banners and stickers are stored in a public bucket with random file names. Someone who has the exact address can open the picture even if your profile is set to friends-only or private. Do not upload anything you would not want to be seen.
* Free Supabase projects pause after a week without activity. Open the dashboard and click Restore if accounts stop working.
