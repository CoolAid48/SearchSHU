# SearchSHU

A small, unofficial read-only prototype for exploring a semester of courses. All six courses, both terms and all section details are fictional. The project makes no requests to Banner or PirateNet. It runs locally with TypeScript in the browser and on the Node.js server.

SearchSHU is an independent, student-developed project and is not officially affiliated with, endorsed by, or maintained by Seton Hall University. The MIT License applies to the project's original source code. University trademarks, branding, and third-party course data are excluded from this license.

## Running SearchSHU Locally (for now)

1. Install [Node.js (LTS)](https://nodejs.org/) and [VS Code](https://code.visualstudio.com/).
2. Clone this repository or select **Code → Download ZIP** and extract it.
3. Open the `SearchSHU` folder in VS Code.
4. Open a terminal (**Terminal → New Terminal**) and run:

```powershell
npm.cmd ci
npm.cmd run dev
```

5. Open [localhost:3000](http://localhost:3000) in your browser.


> [NOTE]
> On macOS/Linux, use `npm` instead of `npm.cmd`.
> Restart the server after modifying TypeScript files.

## Tracing a search

1. [public/index.html](public/index.html) defines the form. [public/style.css](public/style.css) controls the layout.
2. [src/app.ts](src/app.ts) turns the form into a request such as [GET /api/courses?q=Chen&open=1](http://127.0.0.1:3000/api/courses?q=Chen&open=1). It cancels older requests as you type.
3. [src/server.ts](src/server.ts) receives the request and calls the search function in [src/catalog.ts](src/catalog.ts). The browser renders the returned JSON.
4. [src/catalog.test.ts](src/catalog.test.ts) documents how combinations of filters should behave. The compiler generates the JavaScript in `dist/`. Edit the TypeScript source.

## Explore the interface (no real Banner integration yet)

The interaction design takes inspiration from [SearchNEU](https://searchneu.com/). The project uses original TypeScript, styling and a campus illustration. No SearchNEU code, artwork, data feed or credentials are required.

- On the home page, select a term, search with Enter or try an example. Select Catalog to see all courses.
- Search results update as you type. Press `/` to focus the search field. Select a result to open it alongside the list. On phones use Back to results. The URL records the term, query, filters and explicit selection.
- Select a bookmark to save a course across terms on this browser. Private browsing or clearing local storage may remove your list.
- The count on each card covers the sections matching all active filters. A Friday lab counts as a Friday meeting. "Meets on" does not exclude classes meeting on additional days.
- Select a CRN to copy it. No registration is performed. Clipboard access requires a supported browser on localhost or HTTPS. The demo data is static.
