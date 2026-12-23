export type Area = 'shoppingList' | 'recipes' | 'calendar' | 'collections';

/** Poll order: recipes before calendar, the week plan needs the own recipe titles. */
export const AREAS: readonly Area[] = ['shoppingList', 'recipes', 'calendar', 'collections'];

/** Definition of one state object. */
export interface StateDef {
    /** ID below the instance or appliance */
    id: string;
    /** common.name */
    name: string;
    /** common.type */
    type: 'boolean' | 'number' | 'string';
    /** common.role */
    role: string;
    /** common.read */
    read: boolean;
    /** common.write */
    write: boolean;
    /** common.unit */
    unit?: string;
    /** common.states */
    states?: Record<string, string>;
}

export const CHANNELS: Record<Area | 'appliances' | 'search' | 'session', string> = {
    shoppingList: 'Shopping list',
    recipes: 'My recipes',
    calendar: 'Week plan',
    collections: 'Collections',
    appliances: 'Appliances',
    search: 'Recipe search',
    session: 'Session (written by the adapter)',
};

function ro(id: string, name: string, type: StateDef['type'], role: string, extra: Partial<StateDef> = {}): StateDef {
    return { id, name, type, role, read: true, write: false, ...extra };
}

function command(id: string, name: string): StateDef {
    return { id, name, type: 'string', role: 'text', read: true, write: true };
}

export const INFO_STATES: readonly StateDef[] = [
    ro('info.subscriptionActive', 'Cookidoo subscription active', 'boolean', 'indicator'),
    ro('info.subscriptionLevel', 'Cookidoo subscription level', 'string', 'text'),
    ro('info.subscriptionExpires', 'Cookidoo subscription expires', 'number', 'date'),
    ro('info.devices', 'Paired appliance models', 'string', 'text'),
];

export const PUSH_STATE: StateDef = ro('info.pushConnected', 'Receiving live cooking state', 'boolean', 'indicator');

export const SESSION_STATES: readonly StateDef[] = [
    ro('session.refreshToken', 'Login (encrypted)', 'string', 'text'),
    ro('session.fcmCredentials', 'Push registration (encrypted)', 'string', 'text'),
    ro('session.receivedPushes', 'IDs of the last received pushes', 'string', 'json'),
    ro('session.mobileAppId', 'Installation ID sent to Cookidoo', 'string', 'text'),
];

/** Always there: a search causes no traffic until it is used. */
export const SEARCH_STATES: readonly StateDef[] = [
    command('search.query', 'Search recipes'),
    ro('search.results', 'Recipes found', 'string', 'json'),
];

export const AREA_STATES: Record<Area, readonly StateDef[]> = {
    shoppingList: [
        ro('shoppingList.json', 'Shopping list items', 'string', 'json'),
        ro('shoppingList.text', 'Open items', 'string', 'text'),
        ro('shoppingList.count', 'Number of items', 'number', 'value'),
        ro('shoppingList.openCount', 'Number of open items', 'number', 'value'),
        ro('shoppingList.recipes', 'Recipes on the shopping list', 'string', 'json'),
        command('shoppingList.addItem', 'Add an item'),
        command('shoppingList.checkItem', 'Tick an item (ID or name)'),
        command('shoppingList.uncheckItem', 'Untick an item (ID or name)'),
        command('shoppingList.removeItem', 'Remove an added item (ID or name)'),
        command('shoppingList.addRecipe', 'Add the ingredients of a recipe'),
        command('shoppingList.removeRecipe', 'Remove the ingredients of a recipe'),
        {
            id: 'shoppingList.clear',
            name: 'Clear the shopping list',
            type: 'boolean',
            role: 'button',
            read: false,
            write: true,
        },
    ],
    recipes: [
        ro('recipes.json', 'My recipes', 'string', 'json'),
        ro('recipes.count', 'Number of my recipes', 'number', 'value'),
        command('recipes.copy', 'Copy a recipe into My recipes'),
        command('recipes.remove', 'Remove one of my recipes'),
    ],
    calendar: [
        ro('calendar.today', 'Recipes planned for today', 'string', 'json'),
        ro('calendar.todayText', 'Recipes planned for today (text)', 'string', 'text'),
        ro('calendar.week', 'Week plan', 'string', 'json'),
        command('calendar.addRecipe', 'Plan a recipe'),
        command('calendar.removeRecipe', 'Remove a planned recipe'),
    ],
    collections: [
        ro('collections.custom', 'My collections', 'string', 'json'),
        ro('collections.managed', 'Vorwerk collections', 'string', 'json'),
        command('collections.create', 'Create a collection'),
        command('collections.rename', 'Rename a collection'),
        command('collections.remove', 'Remove a collection'),
        command('collections.addRecipe', 'Add a recipe to a collection'),
        command('collections.removeRecipe', 'Remove a recipe from a collection'),
        command('collections.addManaged', 'Add a Vorwerk collection'),
        command('collections.removeManaged', 'Remove a Vorwerk collection'),
    ],
};

/** States below `appliances.<id>`. */
export const APPLIANCE_STATES: readonly StateDef[] = [
    ro('status', 'Cooking state', 'string', 'text', {
        states: {
            idle: 'idle',
            running: 'running',
            paused: 'paused',
            done: 'done',
            acknowledged: 'acknowledged',
            stale: 'stale',
        },
    }),
    ro('active', 'Cooking (running or paused)', 'boolean', 'indicator.working'),
    ro('recipe', 'Recipe', 'string', 'text'),
    ro('recipeId', 'Recipe ID', 'string', 'text'),
    ro('step', 'Step', 'string', 'text'),
    ro('stepNumber', 'Step number', 'number', 'value'),
    ro('stepTotal', 'Number of steps', 'number', 'value'),
    ro('finishAt', 'End of the running step', 'number', 'date.end'),
    ro('temperature', 'Temperature', 'number', 'value.temperature', { unit: '°C' }),
    ro('targetTemperature', 'Target temperature', 'number', 'value.temperature', { unit: '°C' }),
    ro('message', 'Appliance message', 'string', 'text'),
    ro('messageTitle', 'Appliance message title', 'string', 'text'),
    ro('messageCriticality', 'Appliance message criticality', 'string', 'text'),
    ro('lastUpdate', 'Last live update', 'number', 'date'),
];
