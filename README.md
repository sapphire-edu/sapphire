<h1 align="left">
  <img width="36" height="36" alt="favicon" src="https://github.com/user-attachments/assets/f580e616-93c8-40d6-9b87-45bec5ec0ffa" />
  Sapphire
</h1>

Sapphire is a lightweight gradebook designed for NSW high school students. It runs in the browser with fast local storage, and now supports optional cloud sync via Google sign-in, so your data can follow you across devices.

Access it here: https://app.sapphire.neonxsl.dev/

**Highlights**

- Local-first storage (saved in the browser via `localStorage`/`sessionStorage`).
- Optional Google sign-in for cloud sync. Continue as a guest to stay local-only.
- Step-by-step onboarding: sign-in, name, theme + smoothing preview, electives (core subjects included).
- Add subjects and assessments (score, total, weight, date).
- Calendar for upcoming assessments and reminders.
- Analytics with weighted average trend and per-subject score lines (canvas charts).
- Achievements: 20 badges calculated from current and archived marks, including annual challenges and five secrets. Works offline and as a guest.
- Sapphire Wrapped: a full-screen year in review, with slides computed from your own marks and achievements, in your theme's light or dark palette and accent, ending in a report card you can save as an image or copy as text.
- In-app notifications for friend requests, shared assessments and upcoming work.
- Settings panel to update name, theme, graph smoothing, and reset data (local + cloud).

**Preview**

Screenshots use a made-up demo student.

Dashboard: your average, grade, today's classes, subjects and what's coming up.
![Dashboard in the dark theme](docs/screenshots/dashboard-dark.webp)
![Dashboard in the light theme](docs/screenshots/dashboard-light.webp)

Analytics: weighted average over time, recent marks, and progress towards targets.
![Analytics](docs/screenshots/analytics-dark.webp)

Subject details: a subject's trend, its target and what you need next to hit it.
![Subject details](docs/screenshots/subject-light.webp)

Calendar and timetable: upcoming assessments and homework, and your Week A / Week B timetable.
![Calendar](docs/screenshots/calendar-light.webp)
![Timetable](docs/screenshots/timetable-dark.webp)

On a phone:

<img src="docs/screenshots/mobile-dark.webp" alt="Today on a phone" width="320" />

**How to use**

- On first launch, complete onboarding (sign in or continue as guest, then name, theme, and electives).
- Add a subject via the "Add Subject" card.
- Open a subject and add assessments: provide the achieved mark, total mark, optional weighting and a date.
- Use the "Upcoming" panel to schedule reminders for future assessments.
- Open **Study** on desktop or **More → Study** on a phone. In Focus, start a stopwatch, countdown or 25-minute Pomodoro without setting up an assessment. Pick a subject or link an upcoming assessment to track preparation. Tap the mini-timer to return. Pauses and breaks don’t count; stopwatches stop at eight hours.
- **Circles** are invitation-only. Sign in and invite an accepted friend. Sessions start private unless you choose a circle. Friends in that circle can see your subject and timer, not your assessments, results or goals. Choose **Join** to follow a timer or start your own alongside it.
- **Insights** shows finished study time by Sydney day and week, a daily goal, streaks and the past year. Guest history stays on the device; signed-in history is separate. Turn a linked upcoming assessment into a mark to see the time alongside your result.
- When signed in, open **Shared calendars** in Calendar to plan assessments with friends. Hosts invite readers or editors from **People**. Filter by subject or select a highlighted day (open **Dates** on phones). Expand an assessment and choose **Add to planner** for a private copy. Later edits to the shared assessment do not change your copy.
- Visit the Analytics tab to see your weighted trend and per-subject lines.
- Use the Settings panel to update your name, pick a theme, and adjust graph smoothing.
- Open the bell to answer friend requests, add or dismiss shared assessments, or review due work. Opening it clears the unread dot without dismissing anything. Browser notifications are optional.
- Open **Achievements** in the header (the award icon on a phone). **All time** includes lifetime milestones; pick a year to see its annual badges. Dates are based on assessment dates, so corrections to marks or targets can change your collection.
- Badges are private by default. To show up to three to accepted friends, pin them and choose **Save pins**. Select a student on the leaderboard to see their pinned badges, or look in Friends. Your own pins also appear in your profile menu. Hover, focus or tap a badge beside a profile name to see its rarity and unlock rule. Pins stay on your profile until you remove them and save, even if you edit a mark.
- Open Wrapped from the header (it appears once you have marks) to see the year in review, or add `?wrapped=1` to the URL. Wrapped highlights A-range marks (85% and above), new personal bests within each subject and estimated class hours from your timetable. Use **Motion off** for instant reveals or **Report card** to jump to the end. Wrapped also respects the device’s reduced-motion preference.

**Contributing**

- Bug reports and improvements welcome. Open a PR with focused changes.

**Tests**

- `bash server/test.sh` runs the API, packaging, school-year and Study tests, then checks achievements, notification actions and safe rendering of untrusted names and titles in Chromium.
- The browser test uses Chromium or Chrome; set `CHROME=/path/to/browser` if it is not in a usual place.

**License**
See the `LICENSE` file in this repository.
