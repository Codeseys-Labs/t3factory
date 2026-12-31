export interface BrandRules {
  readonly keep: ReadonlyArray<{
    readonly hash: string;
    readonly english: string;
    readonly why: string;
  }>;
  readonly replace: ReadonlyArray<{
    readonly file: string;
    readonly find: string;
    readonly replace: string;
    readonly why: string;
  }>;
}

/** Per file: each mention of upstream's name, by the words around it, and how often it occurs. */
export type BrandInventory = Readonly<
  Record<
    string,
    {
      readonly brand?: Readonly<Record<string, number>>;
      readonly mention?: Readonly<Record<string, number>>;
      readonly preserve?: Readonly<Record<string, number>>;
    }
  >
>;

export type BrandApp = "web" | "mobile" | "desktop" | null;

export interface Brand {
  readonly rules: BrandRules;
  readonly messages: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly root: string;
  readonly brandDir: string;
  readonly inventory: BrandInventory;
  source(file: string, code: string, app: BrandApp, problems?: Array<string>): string | undefined;
  text(file: string, content: string): string;
  audit(
    file: string,
    content: string,
    app: BrandApp,
  ): {
    readonly counts: {
      readonly branded: number;
      readonly mention: number;
      readonly preserve: number;
    };
    readonly problems: Array<string>;
  };
  catalog(file: string, text: string): string | undefined;
  replaceIn(file: string, code: string, problems: Array<string>): string;
  fingerprint(app: "web" | "mobile" | "desktop"): string;
  relative(file: string): string;
}

export function createBrand(root?: string, inventory?: BrandInventory): Brand;
export function scannedFiles(root: string): Array<string>;
export function brand(text: string): string;
export function mentions(text: string): boolean;
export function mayMention(code: string): boolean;
export function brandTranslation(text: string): string;
export const toolRoot: string;
