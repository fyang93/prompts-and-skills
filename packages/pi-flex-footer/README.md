# @fyang93/pi-flex-footer

Show the active model in Pi's interactive footer. On wide terminals, the model shares a line with usage stats. When space is tight, usage stats and the model label wrap onto additional lines without dropping fields.

## Install

From the target project, point Pi at a trusted checkout:

```sh
pkg=/absolute/path/to/agent-kit/packages/pi-flex-footer
pi install --local "$pkg"
```

Omit `--local` to install for the current user. Keep the checkout available: Pi loads the extension directly from it.

Restart Pi or run `/reload`. The footer activates automatically. Resize the terminal to see the layout change.

To uninstall, run `pi remove --local "$pkg"` with the same scope and path.

Once published to npm, the equivalent project install will be `pi install --local npm:@fyang93/pi-flex-footer`. Choose one source, not both.
