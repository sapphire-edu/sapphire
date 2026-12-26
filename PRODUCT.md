# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Core:** the maker and a small circle of friends at the same NSW high school. They use it day to day through the term to log marks as results come back and to see what's coming up.
- **Open audience:** any NSW high school student can use it, without the friend-only features.

## Product Purpose

Sapphire is a lightweight gradebook for NSW high school students. Students enter each assessment (mark, total, weighting, date) per subject and see their weighted average and how it is trending. They also get a calendar of upcoming assessments and a weekly timetable. It exists because schools give students no portal for their marks, and keeping a spreadsheet up to date is too much work. Success means a student always knows where they stand in each subject without having to calculate it.

## Positioning

- Weighted averages and trends update live as marks are entered, which no school system gives students.
- Far less effort than a spreadsheet: onboarding adds the core NSW subjects, and you pick your electives.
- The social layer is a leaderboard among the friends a student accepts: each account picks a username, adds friends by that username, and then compares shared marks, with online/last-seen presence and one-click import of the school's published assessment schedule.

## Operating Context

- Used in the browser, often between classes or as soon as a mark is released. Sessions are short, to log a mark or check what's next.
- NSW school structure: terms, core and elective subjects, weighted assessment tasks, and yearly exams. Friends can import published school schedules, and imported exams follow later date and name changes.
- Data is local-first (`localStorage`). Optional Google sign-in through Clerk syncs grades to Sapphire's own API. Guests stay local-only.
- Live at https://app.sapphire.neonxsl.dev/.

## Capabilities and Constraints

- Tabs: Dashboard (subjects, Upcoming), Analytics (weighted trend, per-subject lines on canvas charts), Calendar, Timetable (grid plus Daily view), Leaderboard (the caller and their accepted friends).
- Settings: name, theme and variant, graph smoothing, and reset (local + cloud). Share/export strings, either subjects only or everything.
- Achievements: a private, on-device collection derived from current and archived marks. Students can choose up to three badges to show to accepted friends on the leaderboard and in Friends. Only pinned IDs are shared, not dates, progress or marks.
- Wrapped: a full-screen year in review opened from the header (`?wrapped=1` also works). The cover and key results use a sapphire spotlight effect. Supporting pages follow the student's light or dark theme. Motion can be turned off, and the final report card can be saved as a PNG or copied as text. Slides that have no data to show skip themselves.
- The Leaderboard tab is always present, signed in or not, and never hidden for want of a session or a friend: the surface explains its own state. What a student sees inside it is themselves plus the friends they accept; nothing compares a student against anyone outside that circle, and schedule import is open to any signed-in student because the published schedule is not personal.
- Social reads are scoped to accepted friends and the student themselves. Inside that scope a read carries the real name a student confirms at sign-up (`profiles.real_name`) with their chosen username beside it; outside it, neither travels. `users.name` and `user_data.user_name` — the name the account arrived with — must never reach another student.
- The leaderboard surface is open to everyone: signed out it offers sign-in, and a student with no friends yet sees their own board with a way to add someone. The last board a student read is cached on the device for offline viewing, labelled with when it was fetched, replaced whole by the next successful read, and deleted on sign-out — it never satisfies a write.
- A student's name lives in exactly one place: `profiles.real_name`, which the gradebook's own name field follows. Renaming yourself reaches your friends' boards, presence and friends list on their next read, with no re-accept.
- Cross-student access lives in the API (`server/src/api.rs` scope subqueries over `friendships`), not in the client. The client only decides what to show.
- **No build step.** The site is plain static HTML/CSS/JS served as files: `js/` per feature, `css/tokens.css` for shared tokens and `css/v2/` for the interface stylesheets. No framework or bundler.
- **One UI.** The 2025 redesign is the only interface. The pre-redesign UI was retired: its stylesheets, its Settings toggle, its tour and its upgrade banner are gone, and a stored choice from the old toggle is rewritten on first load.
- The Rust API stores synced data in SQLite. Keep synced state compact.

## Brand Commitments

- Name: Sapphire. The favicon (`favicon.png`) is the existing mark.
- Visual identity lives in code (`css/tokens.css`, `css/v2/tokens.css`) and is not yet documented in DESIGN.md.

## Evidence on Hand

- README screenshots in dark and light themes.
- No testimonials, user counts, school endorsements, or other claims exist. Do not invent any.

## Product Principles

1. **Your marks are yours.** Comparison and sharing are always opt-in. Grades are personal, and privacy settings decide what anyone else sees.
2. **Zero-effort upkeep.** Logging a mark should take seconds. Anything that feels like maintaining a spreadsheet is a failure.
3. **Know where you stand at a glance.** Weighted averages, trends, and what's next come first. Detail is there on demand.
4. **Works without an account.** Guest mode is fully featured for personal tracking. Sign-in adds sync, not core value.
5. **Friends-only stays friends-only.** Social features serve the circle. The open audience gets a clean personal tool.

## Accessibility & Inclusion

Marks and rankings are sensitive information. Privacy controls must be clear, and their defaults must be conservative. No formal accessibility standard has been set; this is open.
