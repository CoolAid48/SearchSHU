# SearchSHU

SearchSHU helps Seton Hall students find courses, compare sections and plan a semester using data from [Seton Hall’s public Ellucian Banner class search](https://bannerapps.shu.edu/StudentRegistrationSsb/ssb/term/termSelection?mode=search).

## Using SearchSHU

- **Find a course.** Choose a semester and search by title, professor, course code or CRN. Press `/` to focus the search bar. Enter a subject code like `CSAS` to see just that department.
- **Narrow your results.** By default, results include all campuses and academic levels. Filter by campus, level, subject, delivery method, credits, weekday or open seats. Subject and delivery options update as you change campus or level.
- **Compare sections.** Check instructors, meeting times, locations, prerequisites and restrictions. Select a CRN to copy it. Meeting times are Eastern.
- **Track availability.** Open **Seat history** to see recorded changes. Visit **Status** to check Banner availability, import progress and the latest seat checks.
- **Save courses.** Bookmark courses to revisit them across semesters in **Saved**.

### Plan your week

Choose **Add to schedule** beside a section, then open **Schedule** to see your week, total credits and potential time conflicts. Each semester has its own plan. Bookmarks and schedules stay in this browser on this device.

Seat counts can change between updates. Adding a section does NOT reserve a seat or register you. Confirm the details and [register in Banner](https://bannerapps.shu.edu/StudentRegistrationSsb/ssb/registration).

## Run locally

With Node.js 24 installed, run `npm ci` and `npm run dev`, then open [localhost:3000](http://127.0.0.1:3000). A fresh checkout starts with an empty database. See the [setup and deployment guide](DEPLOYMENT.md) to load courses or host SearchSHU with Docker. Run `npm test` for the offline test suite.

## About

Created for Seton Hall students by Aidan Gunsel ’30. Inspired by [SearchNEU](https://searchneu.com/).

SearchSHU is an unofficial project with no affiliation to Seton Hall University or Ellucian Banner. The [MIT License](LICENSE) covers SearchSHU’s original code. University branding and third-party course data are excluded.
