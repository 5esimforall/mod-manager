// @ts-check

import {ModManagerApp, openModManager, openModManagerAsync} from "./app.mjs";
import {MODULE_ID, SETTINGS} from "./constants.mjs";

/** @param {string} key */
const l = key => game.i18n?.localize(`MODMANAGER.${key}`) ?? `MODMANAGER.${key}`;

/**
 * Install a capture-phase interceptor on the settings sidebar.
 *
 * The core "Manage Modules" button is an ApplicationV2 action. Intercepting the
 * click before it reaches the sidebar's delegated action handler lets the user
 * choose between the native manager and this one without replacing core code.
 * @param {HTMLElement | null | undefined} root
 */
function interceptModuleButton(root) {
  if (!root?.addEventListener) return;
  if (root.dataset.modManagerInterceptor === "true") return;
  root.dataset.modManagerInterceptor = "true";
  root.addEventListener("click", event => {
    const target = /** @type {Element | null} */ (event.target);
    const button = target?.closest?.('button[data-app="modules"]');
    if (!button) return;
    if (game.settings?.get(MODULE_ID, SETTINGS.USE_NATIVE)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openModManager();
  }, true);
}

Hooks.once("init", () => {
  if (!game.settings || !game.keybindings) return;

  game.settings.register(MODULE_ID, SETTINGS.USE_NATIVE, {
    name: "MODMANAGER.Settings.UseNative.Name",
    hint: "MODMANAGER.Settings.UseNative.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: false
  });

  game.settings.register(MODULE_ID, SETTINGS.PINNED, {
    name: "MODMANAGER.Settings.Pinned.Name",
    scope: "client",
    config: false,
    type: new foundry.data.fields.ArrayField(new foundry.data.fields.StringField()),
    default: []
  });

  game.settings.register(MODULE_ID, SETTINGS.POSITION, {
    name: "MODMANAGER.Settings.Position.Name",
    scope: "client",
    config: false,
    type: Object,
    default: {}
  });

  game.settings.registerMenu(MODULE_ID, "open", {
    name: "MODMANAGER.Settings.Open.Name",
    label: "MODMANAGER.Settings.Open.Label",
    hint: "MODMANAGER.Settings.Open.Hint",
    icon: "fa-solid fa-diagram-project",
    type: ModManagerApp,
    restricted: true
  });

  const {CONTROL, SHIFT} = foundry.helpers.interaction.KeyboardManager.MODIFIER_KEYS;
  game.keybindings.register(MODULE_ID, "open", {
    name: "MODMANAGER.Keybinding.Open.Name",
    hint: "MODMANAGER.Keybinding.Open.Hint",
    editable: [{key: "KeyM", modifiers: [CONTROL, SHIFT]}],
    restricted: true,
    onDown: () => {
      openModManager();
      return true;
    }
  });

  const mod = game.modules?.get(MODULE_ID);
  if (mod?.active) {
    mod.api = {
      apiVersion: 1,
      open: openModManagerAsync
    };
  }
});

Hooks.on("renderSettings", (_app, html) => {
  const htmlLike = /** @type {HTMLElement & { [index: number]: HTMLElement | undefined }} */ (html);
  const root = htmlLike?.[0] ?? html;
  interceptModuleButton(root);
  if (game.settings?.get(MODULE_ID, SETTINGS.USE_NATIVE)) return;
  const button = /** @type {HTMLButtonElement | null | undefined} */ (root?.querySelector?.('button[data-app="modules"]'));
  if (button) {
    button.dataset.modManager = "custom";
    button.dataset.tooltip = l("Settings.ButtonHint");
  }
});

Hooks.on("clientSettingChanged", key => {
  if (key !== `${MODULE_ID}.${SETTINGS.USE_NATIVE}`) return;
  const button = /** @type {HTMLButtonElement | null | undefined} */ (ui.settings?.element?.querySelector?.('button[data-app="modules"]'));
  if (!button) return;
  if (game.settings?.get(MODULE_ID, SETTINGS.USE_NATIVE)) {
    delete button.dataset.modManager;
    delete button.dataset.tooltip;
  } else {
    button.dataset.modManager = "custom";
    button.dataset.tooltip = l("Settings.ButtonHint");
  }
});
