# Higher or Lower

Two teams take turns placing entries on a line, from lowest to highest. The middle entry is placed at the start.
A wrong placement costs a life and the entry goes back to the pool. Running out of time also costs a life.
Either way, the other team is next. A team with no lives left loses.
If the starting team goes out while the other team is on its last life, the other team gets one final turn: right wins, wrong is a draw. If the pool is emptied, the team with more lives wins.

## 1. Set up Supabase (free)

1. Create an account and a new project at https://supabase.com. Keep the free plan.
2. Open **SQL Editor**, paste all of `supabase/setup.sql`, and click **Run**.
3. Open **Authentication > Users > Add user > Create new user**. Enter your email and a password, and confirm the user automatically.
4. Back in **SQL Editor**, make that user the admin (use your email):

   ```sql
   insert into public.admins select id from auth.users where email = 'you@example.com';
   ```

5. Recommended: in the **Authentication** sign-in settings, turn off new user sign-ups. Players don't need accounts.
6. Copy the project URL and the **publishable** key (or the legacy `anon` key) from the project's API settings into `config.js`.
   Both are safe to publish. Never put the `secret` or `service_role` key there.

## 2. Publish on GitHub Pages

1. Create a **public** GitHub repository and upload everything in this folder, with `index.html` at the top level.
2. Open **Settings > Pages**, choose **Deploy from a branch**, then `main` and `/ (root)`, and save.
3. After a minute or two the site is at `https://<username>.github.io/<repository>/`.

## 3. Play

1. Open the site, click **Admin**, and log in.
2. Click **New quiz**. **Add several images** creates one entry per image, named after the file. You can also paste image URLs instead. Add the values and save.
3. Click **Play**, choose the lives, timer and starting team, then send players the link or the 5-character code.
4. Click **Start game** once everyone has picked a team.

## Good to know

- Pasted image URLs only work while the other site keeps the image online and allows linking. Uploaded images are safer.
- After changing `supabase/setup.sql`, run the whole file again in the SQL Editor. Your quizzes are kept.
- With an even number of entries, the lower of the two middle ones is placed first.
- Entries with the same value are correct on either side of each other.
- Only the first entry shows its value during the game. The rest are revealed at the end. Hidden values never reach players' browsers, so they can't be looked up there.
- Editing or deleting a quiz doesn't affect games already created from it.
- Games are deleted once they are more than 7 days old, the next time you create one.
- Supabase pauses free projects after about a week without use. If the site stops working, resume the project in the Supabase dashboard.
