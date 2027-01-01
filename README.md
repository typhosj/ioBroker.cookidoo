![Logo](admin/cookidoo.png)

# ioBroker.cookidoo

[![NPM version](https://img.shields.io/npm/v/iobroker.cookidoo.svg)](https://www.npmjs.com/package/iobroker.cookidoo)
[![Downloads](https://img.shields.io/npm/dm/iobroker.cookidoo.svg)](https://www.npmjs.com/package/iobroker.cookidoo)
![Test and Release](https://github.com/typhosj/ioBroker.cookidoo/workflows/Test%20and%20Release/badge.svg)

Connects a [Vorwerk Cookidoo](https://cookidoo.de) account to ioBroker: shopping list, week plan, your own recipes, collections, recipe search, and the live cooking state of a Thermomix TM7. Only the live cooking state needs a TM7; everything else works with any Cookidoo account.

## Disclaimer

**This is an independent, unofficial open-source project. It is not affiliated with, endorsed, sponsored or supported by Vorwerk.**

- Vorwerk, Thermomix, Cookidoo and TM7 are trademarks of their respective owners. They are used here only to name the service and the appliances the adapter works with.
- There is no official public interface. The adapter uses the undocumented interface of the Cookidoo app and signs in with the app's client ID. Vorwerk can change or close it at any time without notice. You use the adapter at your own risk. If the interface fails, the adapter keeps the last values and reports the error.
- The live cooking state is for information only and may be late, missing or wrong. Do not rely on it for safety; the Thermomix still needs your supervision as described in its manual.
- Please do not contact Vorwerk support about this adapter. Report problems in this repository's issues.

## Requirements

- A Cookidoo account with email address and password. Other login methods are not supported.
- js-controller 6.0.11 or newer, admin 7.6.20 or newer, Node.js 22 or newer.
- For the live cooking state: a Thermomix TM7 connected to the account with remote monitoring switched on, an active Cookidoo subscription, and outgoing TCP port 5228 open. The messages come through Google's push service (Firebase Cloud Messaging).

## Live cooking state: testers wanted

The live cooking state was built from the message format that other projects have documented, **without a running appliance**. It has not been tested with a real TM7 yet, so values may be missing or wrong. If you own one, please create a [diagnostics file](#diagnostics) after cooking and attach it to an [issue](https://github.com/typhosj/ioBroker.cookidoo/issues), also when everything works.

As far as known, Vorwerk sends a message when cooking starts, pauses or ends, when the appliance shows a message, and for steps of three minutes or longer. Shorter steps do not show up.

## Settings

| Setting | Meaning |
| --- | --- |
| Email, Password | Your Cookidoo login. The password is stored encrypted. |
| Country and language | The Cookidoo site of your account, e.g. `DE – de-DE` for cookidoo.de. |
| Live cooking state, Shopping list, Week plan, My recipes, Collections | What the adapter reads. Switching one off deletes its states, except those with custom settings of another adapter, e.g. history: they stay with their last values, and the log names them. |
| Update interval (minutes) | 1 to 60, default 10. Applies to the lists; the live cooking state arrives on its own. |
| Following weeks in the week plan | 0 to 4, default 1. With 0, only the current week is read. |
| Usually at home | Ingredients separated by commas, e.g. `salt, pepper, sugar`. The widgets do not select them when you [transfer ingredients](#ingredients-to-any-shopping-list). |

If Cookidoo rejects the email address or password, the adapter logs an error and stays idle until you change the settings or restart the instance, because repeated attempts could lock your account. It does the same after three logins in a row that Cookidoo answered in an unexpected way. If email and password are correct, Vorwerk may have changed the login.

If Cookidoo cannot be reached or the login fails for another reason, the adapter tries again after 1, 2, 5 and then every 15 minutes. After a failed login, commands do not log in earlier either; they fail with the same error until then.

If Cookidoo refuses only one list (error 403), that list keeps its last values, the log shows one warning and everything else goes on.

## States

| State | Content |
| --- | --- |
| `info.connection` | Logged in and Cookidoo reachable |
| `info.pushConnected` | Connected to the push service for the live cooking state |
| `info.subscriptionActive`, `.subscriptionLevel`, `.subscriptionExpires` | Your Cookidoo subscription, read once a day |
| `info.devices` | Models of your appliances, e.g. `TM7`, read once a day |
| `appliances.<id>.status` | `idle` (nothing to show), `running`, `paused`, `done`, `acknowledged` or `stale` |
| `appliances.<id>.active` | `true` while `status` is `running` or `paused` |
| `appliances.<id>.recipe`, `.recipeId` | What is cooking |
| `appliances.<id>.step`, `.stepNumber`, `.stepTotal` | Current step, e.g. `5/9`, `5` and `9` |
| `appliances.<id>.finishAt` | End of the running step as a timestamp in milliseconds; the remaining time is `finishAt - Date.now()` |
| `appliances.<id>.temperature`, `.targetTemperature` | Temperatures in °C |
| `appliances.<id>.message`, `.messageTitle`, `.messageCriticality` | Message of the appliance |
| `appliances.<id>.lastUpdate` | Time of the last live message |
| `shoppingList.json` | All items |
| `shoppingList.text` | Open items as text, separated by commas |
| `shoppingList.count`, `.openCount` | Number of all items and of open items |
| `shoppingList.recipes` | Recipes whose ingredients are on the list |
| `calendar.today`, `.todayText` | Recipes planned for today, as JSON and as text |
| `calendar.week` | Current week and the following weeks from the settings |
| `recipes.json`, `.count` | My recipes |
| `collections.custom`, `.managed` | Your own collections, and the Vorwerk collections you added |
| `search.results` | Recipes found by the last search written to `search.query` |

`<id>` is the first 12 characters of the appliance's remote monitoring ID. An appliance appears when Cookidoo lists it for remote monitoring or when its first message arrives; at most 20 are created.

`status` becomes `stale`, and `active` becomes `false`, when an expected message did not arrive in time or when the adapter was restarted while something was cooking. The next message corrects it.

`status` becomes `idle` at the time Cookidoo sends for removing the display, or when the adapter was restarted after `done` or `acknowledged`. `active` is then `false` and all other values except `lastUpdate` are empty (`null`).

If the push service cannot be reached, the log shows one warning. Then check whether your firewall blocks outgoing TCP port 5228 to `mtalk.google.com`.

The states below `session` hold the encrypted login and push registration and the IDs of the last received pushes. The adapter writes them; do not change them.

### JSON formats

- `shoppingList.json`: `[{id, name, quantity, unit, checked, kind, recipeId}]`. `kind` is `"ingredient"` (from a recipe) or `"additional"` (added by hand). `quantity`, `unit` and `recipeId` can be `null`.
- `shoppingList.recipes`: `[{id, title, custom}]`. `custom` is `true` for one of your own recipes.
- `calendar.today`: `{date, recipes: [{id, title, totalTime, custom, image}]}` with `date` as `YYYY-MM-DD`
- `calendar.week`: an array of such days
- `recipes.json`: `[{id, title, totalTime, servings, basedOn, image}]`. `basedOn` is the ID of the copied Cookidoo recipe or `null`.
- `collections.custom` and `.managed`: `[{id, title, chapters: [{title, recipes: [{id, title, image}]}]}]`
- `search.results`: `[{id, title, totalTime, rating, image}]`, at most 20 hits in Cookidoo's order; `[]` when nothing was found. `rating` is the average rating up to 5, or `null`.

`image` is the address of the recipe picture on one of Vorwerk's image servers, or `null`. The device that shows it needs internet access.

`totalTime` is in seconds. Times, servings and the title of an own recipe in the week plan are `null` when unknown.

The JSON lists hold at most 500 entries, the text states `shoppingList.text` and `calendar.todayText` at most 2,000 characters. At most 20 pages of each kind of collection are read.

## Commands

Write the value with `ack: false`. On success the adapter confirms the value with `ack: true` and reads the changed area again. On failure the value stays unconfirmed and the log gives the reason. Commands run one after another; at most 20 can be running or waiting.

| State | Value |
| --- | --- |
| `shoppingList.addItem` | Text of one item, 1 to 200 characters, e.g. `Milk` |
| `shoppingList.checkItem`, `.uncheckItem` | Item ID or name |
| `shoppingList.removeItem` | ID or name of an item added by hand |
| `shoppingList.addRecipe`, `.removeRecipe` | Recipe |
| `shoppingList.clear` | `true`; empties the whole list |
| `calendar.addRecipe`, `.removeRecipe` | Recipe for today, or `{"recipe": "r907016", "date": "2026-12-24"}` |
| `recipes.copy` | Cookidoo recipe to copy into My recipes |
| `recipes.remove` | One of your own recipes |
| `collections.create` | Title, 1 to 100 characters |
| `collections.rename` | `{"collection": "<ID of your collection>", "title": "Pasta"}`; title 1 to 100 characters |
| `collections.remove` | One of your own collections |
| `collections.addRecipe`, `.removeRecipe` | `{"collection": "<ID of your collection>", "recipe": "r907016"}`; Cookidoo recipes only |
| `collections.addManaged`, `.removeManaged` | Vorwerk collection, e.g. `col500561` |
| `search.query` | Search text, 1 to 100 characters, e.g. `Pumpkin soup`, or an object with [filters](#search-filters). The adapter writes `search.results` before it confirms the value. |

- **Recipe:** the ID of a Cookidoo recipe (`r907016`), the ID of one of your own recipes (26 characters, from `recipes.json`), or the `https` address of the recipe page on Cookidoo.
- **Collection:** the ID from `collections.custom` or `.managed`, or the `https` address of its page on Cookidoo.
- **Item name:** the whole name, in upper or lower case. If several items have the same name, use the ID from `shoppingList.json`. When ticking or unticking, the name is enough if only one of them still has to change.
- **Date:** `YYYY-MM-DD`, from 30 days ago to 365 days ahead.

### Commands with sendTo

The same commands work in scripts with `sendTo` and an object as message:

```js
sendTo('cookidoo.0', 'shoppingList.addItem', { name: 'Milk' }, answer => log(JSON.stringify(answer)));
sendTo('cookidoo.0', 'calendar.addRecipe', { recipe: 'r907016', date: '2026-12-24' }, answer => log(JSON.stringify(answer)));
```

The answer is `{ ok: true, id: '…' }` or `{ ok: false, error: 'not found' }`. `id` is the item, recipe or collection concerned and can be missing.

| Command | Message |
| --- | --- |
| `shoppingList.addItem` | `{name}` |
| `shoppingList.checkItem`, `.uncheckItem`, `.removeItem` | `{item}` |
| `shoppingList.addRecipe`, `.removeRecipe`, `recipes.copy`, `recipes.remove` | `{recipe}` |
| `shoppingList.clear` | `{}` |
| `calendar.addRecipe`, `.removeRecipe` | `{recipe, date}`, `date` is optional |
| `collections.create` | `{title}` |
| `collections.rename` | `{collection, title}` |
| `collections.remove`, `.addManaged`, `.removeManaged` | `{collection}` |
| `collections.addRecipe`, `.removeRecipe` | `{collection, recipe}` |
| `search.recipes` | `{query, ingredients, maxMinutes, ownLanguage}`, see [search filters](#search-filters) |
| `search.suggestions` | `{}` |
| `recipes.details` | `{recipe}` |

`search.recipes` answers `{ ok: true, recipes: [...] }` with the entries of `search.results` and leaves that state unchanged. The ID of a hit works in all recipe commands, for example to plan the first one for today:

```js
sendTo('cookidoo.0', 'search.recipes', { query: 'Pumpkin soup' }, answer => {
    if (answer.ok && answer.recipes.length) {
        sendTo('cookidoo.0', 'calendar.addRecipe', { recipe: answer.recipes[0].id });
    }
});
```

#### Search filters

```js
sendTo('cookidoo.0', 'search.recipes', { ingredients: ['Kartoffeln', 'Porree'], maxMinutes: 30, ownLanguage: true }, answer => log(JSON.stringify(answer)));
```

`search.query` takes the same object as JSON. At least one of `query`, `ingredients` and `maxMinutes` is needed.

- `query`: search text
- `ingredients`: list of 1 to 10 ingredients; a recipe must contain all of them. Cookidoo finds an ingredient only by the exact name it uses in its recipes, often the plural: on cookidoo.de `Porree` has hits, `Lauch` has none. Upper and lower case do not matter.
- `maxMinutes`: longest total time, `15`, `30` or `45`. Cookidoo knows no other steps.
- `ownLanguage`: `true` finds only recipes in the language from the settings. Without it, a search for ingredients can also find recipes in other languages.

`search.suggestions` answers in the same form with up to 20 recipes that Cookidoo shows before anything is searched, in the language of the configured market.

`recipes.details` reads one recipe with its ingredients. It has no state and changes nothing:

```js
sendTo('cookidoo.0', 'recipes.details', { recipe: 'r907016' }, answer => log(JSON.stringify(answer)));
```

It answers `{ ok: true, recipe: {...} }` with:

- `id`, `title`, `image`, and `url`, the address of the recipe page
- `totalTime` and `activeTime` in seconds
- `servings` and `servingsUnit`, e.g. `6` and `"portions"`; `servingsUnit` is `null` for one of your own recipes
- `difficulty`: `"easy"`, `"medium"` or `"advanced"`
- `categories`: titles of the categories, e.g. `["Suppen"]`, or `[]`
- `nutrition`: `{quantity, unit, values: [{type, value, unit}]}`. `quantity` and `unit` say what the values are for, e.g. `1` and `"Portion"`. `type` is Cookidoo's name: `kcal`, `kJ`, `protein`, `carb2` (carbohydrates), `fat`, `saturatedFat`, `dietaryFibre` or `sodium`.
- `ingredients`: `[{title, items: [{name, quantity, quantityTo, unit, preparation, optional, alternative}]}]`, or `null` when there are none

`quantityTo` is the upper end of a range such as 25–30 g. `alternative` is an ingredient that can be used instead, or `null`. For your own recipes, `name` holds the whole line including the amount, and difficulty, categories and nutrition are missing. Everything unknown is `null`.

## Widgets for vis-2

The adapter brings four widgets for vis-2, made for a tablet in the kitchen and usable on a phone. They load in vis-2 with React 18 as well as with React 19. Without vis-2 they are not used and nothing else has to be installed.

- When vis-2 runs as a user who is not an administrator, the user group needs the right `sendto` (in the admin under "Users", the group's permissions). The group `user` does not have it by default. Without it the widgets show the data, but search, ingredients and all commands answer with an error.
- When vis-2 runs on another host than this adapter, the widgets are fetched from there with js-controller 8 or newer and a current vis-2. With older versions, install the adapter on the host of vis-2 too; it needs no instance there.

Every widget has the attribute "cookidoo instance", by default `cookidoo.0`. The colours follow the vis-2 theme, light
or dark. For a view with its own colours, set them in the group "Colours" of the widget: background, text, accent, buttons and text fields. Empty
colours are derived. The recipe dialog uses the colours and the font of the widget too. The layout follows the width of the widget: narrow widgets show one column.

- **Shopping list**: a tap ticks an item, ticked items move to the bottom or are hidden. New items can be
  added and items added by hand removed. Ingredients of a recipe can only be ticked, because Cookidoo offers no way
  to remove a single one. "Clear list" removes everything after a question; an attribute hides it.
- **Week plan**: the current week from Monday, plus the weeks ahead that the instance is set to read. A tap on a
  recipe opens it.
- **Recipes**: search, your own recipes, and your collections. The search starts while you type, from three characters
  on; before that it shows six suggestions from Cookidoo. "Filters" limits the total time, the language and the
  ingredients; ingredients count once you press Enter or "Search", see [search filters](#search-filters). Each tab can be switched off.
  In the collections tab you can create a collection, and rename or delete one of your own.
- **Cooking state**: recipe, step, remaining time, temperatures and message of a Thermomix TM7. An attribute hides
  the widget while nothing is cooking.

A tap on a recipe opens a dialog with picture, times, difficulty, nutrition values and ingredients. From there you can plan it for a day, put its
ingredients on the shopping list (an attribute hides this) or open its page in Cookidoo (an attribute
hides the link, for example on a kiosk tablet). "Collections" shows your own collections with a tick where the
recipe is in: a tap adds or removes it, and a new collection takes the recipe at once. To move a recipe, tick the new
collection and untick the old one. This is for Cookidoo recipes only, not for your own. The preparation steps are not shown; they are on
the appliance and in Cookidoo.

When a widget says that an area is switched off, switch it on in the settings of the cookidoo instance.

The remaining time in the cooking state is counted with the clock of the device that shows it. When that clock is wrong, so is the time.

### Ingredients to any shopping list

The recipe dialog can write chosen ingredients to a state, one after the other. In the widget "Recipes" or "Week plan",
select it in the attribute "Target for ingredients". Any writable text state that takes new items will do:

| Target | State | Format |
| --- | --- | --- |
| [bring](https://github.com/foxriver76/ioBroker.bring) | `bring.0.<list>.saveItemTranslated` | `Butter, 50 g` |
| [kitchenowl](https://github.com/n1tr0-5urf3r/ioBroker.kitchenowl) | `kitchenowl.0.households.<id>.shoppingLists.<list>.addItemByName` | JSON |
| [alexa-shoppinglist](https://github.com/MiRo1310/ioBroker.alexa-shoppinglist) | its state `add_position` | `50 g butter` |
| Your own script | a state of yours below `0_userdata.0` | as you like |

The dialog then has the button "Transfer ingredients": untick what you do not need, then confirm. Optional ingredients
are not ticked at first. The attribute "Format of the ingredients" sets how each one is written: `Butter, 50 g`,
`50 g butter`, `Butter`, or JSON such as `{"name":"Butter","description":"50 g"}`.

- Salt, pepper and the like: enter them in the instance settings under "Usually at home". While you choose, they stand in a group of their own at the end, not ticked. Only whole words count: `sugar` finds "brown sugar", but not "sugarcane". This does not apply to "Add to shopping list", because Cookidoo always takes the whole recipe.
- Several amounts of the same ingredient become one item, e.g. "Butter, 50 g + 20 g".
- The amounts are those of the recipe; they are not converted to other servings.
- The widget waits up to 5 seconds for the target to confirm an item (`ack`). Without it, the rest is still sent and the dialog says that it was not confirmed. That is normal for a state of your own. For an adapter, look into its log.
- Bring: if an item is already on the list, its details are replaced with the new ones.
- When vis-2 runs as a user who is not an administrator, the user needs the right to write states, and the right to read objects for "Usually at home".

### Pictures and internet access### Pictures and internet access

The browser loads the recipe pictures from Vorwerk's image server, which sees the IP address of your device. No
other data goes there, and the widgets store no pictures.

A recipe without a picture, or whose picture cannot be loaded, gets a drawing instead. On a device without internet access
all recipes show the drawing and "Open in Cookidoo" leads nowhere; everything else works as long as the ioBroker host has
internet access.

### Switching from vis-2-widgets-cookidoo

Up to version 0.2.0 the widgets were a separate adapter, `vis-2-widgets-cookidoo`. Do not use both at the same time.

1. Back up your vis-2 project (export it in the project settings).
2. Update this adapter and delete the adapter `vis-2-widgets-cookidoo`.
3. vis-2 stores the name of the old adapter in every widget. In the exported project, replace `"widgetSet": "vis-2-widgets-cookidoo"` with `"widgetSet": "cookidoo"` and import it again, or add the widgets again in the editor. All other settings of the widgets stay valid.

## Not supported

The live cooking state of models other than the TM7, starting or controlling the appliance, creating or editing recipe content, and excluding ingredients in the recipe search.

## Diagnostics

The button "Create diagnostics file" in the instance settings saves `diagnostics.json` in the files of the instance (Admin → Files → `cookidoo.0`). The instance must be running and set up with a login that Cookidoo has not rejected.

The file contains:

- the adapter version, the models of your appliances and the subscription level
- the last 20 live messages since the adapter started, so create the file before you restart the instance
- the structure of the subscription data and your lists: field names and value types, not the content

Email addresses, passwords, tokens and long IDs are removed from the live messages; the appliance ID is shortened to 12 characters. Texts such as recipe names and appliance messages remain, and so can the 26-character IDs of your own recipes and collections. Look through the file before you attach it to an issue, and delete it afterwards.

## Changelog

<!--
    Placeholder for the next version (at the beginning of the line):
    ### **WORK IN PROGRESS**
-->

### **WORK IN PROGRESS**

- (typhosj) Recipe search: filters for ingredients, total time and language, in `search.query`, `search.recipes` and the recipe widget
- (typhosj) `recipes.details` and the recipe dialog: difficulty, categories and nutrition values
- (typhosj) Recipe and week plan widgets: write selected ingredients of a recipe to any state, e.g. of a shopping list adapter; new setting "Usually at home" for salt, pepper and the like

### 0.4.0 (2026-12-24)

- (typhosj) The vis-2 widgets are now part of this adapter: shopping list, week plan, recipes and cooking state. They replace the adapter `vis-2-widgets-cookidoo`; see "Switching from vis-2-widgets-cookidoo" in the README
- (typhosj) Recipe and week plan widgets: new option to hide the link "Open in Cookidoo" in the recipe, for example on a kiosk tablet

### 0.3.0 (2026-12-23)

- (typhosj) New command `collections.rename`: gives one of your own collections a new title

### 0.2.1 (2026-12-23)

- (typhosj) Switching off an area no longer deletes states with custom settings of another adapter, e.g. history. They are kept, and the log names them
- (typhosj) Replaced the outdated setting `common.messagebox` with `common.supportedMessages`

### 0.2.0 (2026-12-23)

- (typhosj) Recipe pictures: search results, week plan, own recipes and collections contain the new field `image`
- (typhosj) New `sendTo` command `recipes.details`: times, servings and ingredients of a recipe, and the address of its page
- (typhosj) New `sendTo` command `search.suggestions`: the recipes Cookidoo shows before anything is searched

### 0.1.0 (2026-12-22)

- (typhosj) Initial release: shopping list, week plan, own recipes and collections with commands; recipe search; live cooking state of the Thermomix TM7, not yet tested with an appliance

Older changes: [CHANGELOG_OLD.md](CHANGELOG_OLD.md)

## License

MIT License

Copyright (c) 2026 typhosj <typhosj@gmx.de>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
