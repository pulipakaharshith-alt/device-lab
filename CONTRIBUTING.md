# Contributing

Thanks for helping make Device lab better. Bug reports, ideas and fixes are all welcome.

## Report a bug or ask for something

Open an [issue](../../issues/new/choose). For bugs, say what you did, what you expected and what happened,
and add a screenshot or the last lines of the wall's Activity panel.

## Make a change

1. Fork the repo and make a branch.
2. Run the helper against any project to see your change:
   ```sh
   node helper/lab.mjs start --project ~/code/my-site --mock   # mock phones, works on any computer
   open http://127.0.0.1:4545
   ```
3. Run the click-through test before you open a pull request (needs Playwright: `npm i -g playwright`):
   ```sh
   node test/e2e.mjs
   ```
4. Open a pull request that says what changed and why.

## Style

- No dependencies in the helper: it runs on plain Node 18+.
- Short, plain words in anything a user reads. Say what is true.
- Follow the Apple design rules in `skills/apple-design` for anything on screen: system fonts,
  4.5:1 contrast, 44 px touch targets.
- Templates in `templates/` are original designs: one self-contained `index.html`, nothing loaded from the
  internet, fictional names, responsive at 390, 834 and 1440 px.

## License of contributions

Device lab is under the [PolyForm Shield License 1.0.0](LICENSE.md). By opening a pull request you agree
that your contribution is licensed under the same terms, and that UNYFO, Inc. may also license it under
other terms.
