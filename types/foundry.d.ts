/**
 * Minimal Foundry configuration augmentations for Mod Manager.
 * Core Foundry globals and types are provided by `fvtt-types`.
 * Kept outside module/ so release archives remain zero-build native ESM.
 */

import type { ColdVaultState, ModuleFilter } from "./catalog.d.ts";

export interface ModManagerOpenOptions {
  filter?: ModuleFilter;
  query?: string;
  action?: "disable-cold-vault" | null;
}

export interface ModManagerApi {
  readonly apiVersion: 1;
  open(options?: ModManagerOpenOptions): Promise<unknown>;
}

export type WindowPositionSetting = {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
};

declare module "fvtt-types/configuration" {
  interface ModuleConfig {
    "mod-manager": {
      api?: ModManagerApi;
    };
    "cold-fish": {
      api?: {
        getSealedModules?: () => ColdVaultState | null | undefined;
        loadSealedModules?: (options?: {
          snapshotId?: string | null;
          force?: boolean;
        }) => Promise<ColdVaultState | null | undefined>;
      };
    };
    "sidebar-layout": {
      api?: {
        registerAction?: (action: {
          id: string;
          label: string;
          icon: string;
          onClick: () => void;
          visible?: () => boolean;
        }) => boolean | void;
      };
    };
  }

  interface SettingConfig {
    "mod-manager.useNativeManager": boolean;
    "mod-manager.pinnedModules": foundry.data.fields.ArrayField<foundry.data.fields.StringField>;
    "mod-manager.windowPosition": WindowPositionSetting;
  }

  namespace Hooks {
    interface HookConfig {
      coldFishSnapshotChanged: (payload?: {
        snapshotId?: string | null;
        storePath?: string;
      }) => void;
    }
  }
}
