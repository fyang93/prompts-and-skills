# @norepfy/pi-flex-footer

Show the active model in Pi's interactive footer. On wide terminals, the model shares a line with usage stats. When space is tight, usage stats and the model label wrap onto additional lines without dropping fields.

## Install

```sh
pi install --local npm:@norepfy/pi-flex-footer
```

Omit `--local` to install for the current user. To uninstall, run `pi remove --local npm:@norepfy/pi-flex-footer` with the same scope.

For local development, install a trusted checkout instead: `pi install --local /absolute/path/to/pi-kit/packages/pi-flex-footer`. Keep the checkout available. Do not also load the same extension from the pi-kit Git package.

Restart Pi or run `/reload`. The footer activates automatically. Resize the terminal to see the layout change.
