import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { formatAbiItem } from "abitype";
import ts from "typescript";

const checkout = process.env.STATICS_WALLET_SDK_REPOSITORY?.trim();
if (!checkout) throw new Error("Set STATICS_WALLET_SDK_REPOSITORY to the reviewed SDK checkout.");
const git = (...args) => execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
if (git("status", "--porcelain", "--untracked-files=all"))
  throw new Error("Wallet SDK checkout is dirty.");
execFileSync("npm", ["run", "build"], { cwd: checkout, stdio: "inherit" });

const vendor = new URL("../vendor/statics-sdk/", import.meta.url);
const source = (path) => readFileSync(resolve(checkout, path), "utf8");
const installed = (path) => readFileSync(new URL(path, vendor), "utf8");
function write(path, bytes) {
  const target = new URL(path, vendor);
  if (!existsSync(target) || installed(path) !== bytes) writeFileSync(target, bytes);
}
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sdk = await import(pathToFileURL(resolve(checkout, "dist/index.js")).href);
const pkg = JSON.parse(installed("package.json"));
const commit = git("rev-parse", "HEAD");
const provenance = JSON.parse(installed("provenance.json"));
if (provenance.basketConversionSource?.commit !== commit)
  throw new Error("Sync the conversion and wallet SDK overlays from the same reviewed checkout.");
const artifacts = new Map();
const retired = new Set([
  "createAndDepositBasketCollateral",
  "depositBasketCollateral",
  "withdrawBasketCollateral",
  "createAndMintBasketCollateral",
  "mintBasketCollateral",
  "redeemBasketCollateral",
  "basketCollateralPosition",
  "redeemImpairedBasketCollateral",
  "getBasketRewardAssets",
  "getBasketRewards",
  "claimBasketRewards",
  "basketRewardState",
  "BasketRewardAccrued",
  "BasketRewardSettled",
  "BasketRewardClaimed",
  "BasketRewardDustRouted",
  "BasketCollateralDeposited",
  "BasketCollateralWithdrawn",
  "BasketCollateralRedeemed",
  "basketIdsOfPosition",
  "loanIdsOfPosition",
  "liquidityPositionIdsOfPosition",
  "borrowAndStakeLiquidity",
  "BorrowedLiquidityStaked",
  "canAccrueBasketRewards",
  "claimBasketHolderReward",
  "InvalidExtensionInputLength",
]);
const launch = [
  "createBasket",
  "canonicalPool",
  "basketCreationConfigurationHash",
  "prepareBasketToken",
  "createBasketPrepared",
  "createBasketStaged",
  "continueBasketLaunch",
  "cancelBasketLaunch",
  "preparedBasketContracts",
  "basketLaunchProgress",
  "BasketLaunchProgress",
  "BasketLaunchCancelled",
  "PreparedBasketTokenDeployed",
  "protocolPolActivationFee",
  "isBasketAssetImpaired",
  "redeemImpaired",
  "quoteRedeemImpaired",
];
const wallet = [
  ...sdk.staticsWalletCreditAbi,
  ...sdk.staticsBasketHolderRewardsAbi,
  ...sdk.staticsPositionPortfolioAbi,
];
const canonical = sdk.staticsAbi.filter(({ name }) =>
  [
    ...launch,
    "mint",
    "redeem",
    "registerMorphoMarket",
    "morphoMarket",
    "MorphoMarketRegistered",
  ].includes(name)
);
const updates = [...wallet, ...canonical];
const walletNames = new Set(updates.map(({ name }) => name));

function statements(text) {
  const file = ts.createSourceFile("artifact.ts", text, ts.ScriptTarget.Latest, true);
  return new Map(
    file.statements.flatMap((statement) => {
      const name = ts.isVariableStatement(statement)
        ? statement.declarationList.declarations[0].name
        : statement.name;
      return name && ts.isIdentifier(name) ? [[name.text, statement]] : [];
    })
  );
}
function declarationTuple(statement) {
  const type = statement.declarationList.declarations[0].type;
  if (!ts.isTypeOperatorNode(type) || !ts.isTupleTypeNode(type.type)) {
    throw new Error("Expected a generated readonly ABI tuple.");
  }
  return type.type;
}
function itemName(item) {
  const name = item.members?.find((member) => member.name?.getText() === "name");
  return name?.type?.literal?.text;
}
function updater(text, nodes, callback) {
  return [...nodes.entries()]
    .sort((a, b) => b[1].getStart() - a[1].getStart())
    .reduce((updated, [name, statement]) => {
      const replacement = callback(name, statement);
      return replacement === undefined
        ? updated
        : updated.slice(0, replacement ? statement.getStart() : statement.getFullStart()) +
            replacement +
            updated.slice(statement.end);
    }, text);
}

const launchHelpers = [
  "buildCreateBasketTransaction",
  "readBasketCreationConfigurationHash",
  "buildPrepareBasketTokenCall",
  "buildCreatePreparedBasketTransaction",
  "buildCreateStagedBasketTransaction",
  "buildContinueBasketLaunchTransaction",
  "validatedBasketLaunchPools",
  "basketLaunchValue",
  "_validateTickSpacing",
  "_validateStaticLpFee",
  "_validateUint256",
  "MIN_TICK_SPACING",
  "MAX_TICK_SPACING",
  "MAX_STATIC_LP_FEE_PIPS",
];
const copied = [
  ...launchHelpers,
  "buildMintCall",
  "buildRedeemCall",
  "buildRedeemImpairedCall",
  "PoolLaunchParams",
  "BasketLaunchTerms",
  "LoanSnapshot",
  "PositionPortfolioCounts",
  "MorphoMarketParams",
  "StaticsMorphoMarket",
  "StaticsPositionEventName",
  "StaticsLendingEventName",
  "staticsLendingErrorAbi",
];
const replaced = new Set([
  ...copied,
  "staticsCollateralErrorAbi",
  "staticsPositionPortfolioAbi",
  ...Object.keys(await import(pathToFileURL(resolve(checkout, "dist/basket-wallet.js")).href)),
  ...[...retired].map((name) => `build${name[0].toUpperCase()}${name.slice(1)}Call`),
]);
const sdkDeclarations = statements(source("dist/index.d.ts"));
const portfolio = declarationTuple(
  statements(source("dist/basket-wallet.d.ts")).get("staticsPositionPortfolioAbi")
);
const creditTypes = statements(source("dist/basket-wallet.d.ts"));
const token = declarationTuple(creditTypes.get("staticsBasketWalletTokenAbi"));
const packedError = sdk.staticsBasketErrorAbi.find(({ name }) => name === "InvalidPackedAmounts");
const packedErrorType = declarationTuple(
  sdkDeclarations.get("staticsBasketErrorAbi")
).elements.find((item) => itemName(item) === packedError.name);
const freshTypes = new Map([
  ...declarationTuple(sdkDeclarations.get("staticsAbi")).elements.map((item) => [
    itemName(item),
    item,
  ]),
  ...portfolio.elements.map((item) => [itemName(item), item]),
]);
function publish(path, bytes) {
  artifacts.set(path, bytes);
  provenance.checksums[path] = hash(bytes);
}
function patchAbiRuntime(name, text, phaseOne) {
  const itemsByAbi = {
    staticsAbi: updates.filter(({ name }) => !phaseOne || name !== "globalRewardAssetsOfPosition"),
    basketTokenAbi: sdk.staticsBasketWalletTokenAbi,
    staticsBasketErrorAbi: [packedError],
  };
  if (!Object.hasOwn(itemsByAbi, name)) return undefined;
  const items = itemsByAbi[name];
  const omit =
    name === "staticsAbi"
      ? new Set([...retired, ...walletNames])
      : new Set(items.map(({ name }) => name));
  const filtered = text.replace(/^ +"(?:error|event|function) ([\w$]+)\(.+",\n/gm, (line, name) =>
    omit.has(name) ? "" : line
  );
  const firstAbiArray = filtered.indexOf("parseAbi([") + "parseAbi([".length;
  const signatures = items.map((item) => `    ${JSON.stringify(formatAbiItem(item))},`).join("\n");
  return filtered.slice(0, firstAbiArray) + "\n" + signatures + filtered.slice(firstAbiArray);
}
function patchAbiTypes(name, statement) {
  const additionsByAbi = {
    staticsAbi: updates.map(({ name }) => freshTypes.get(name)),
    basketTokenAbi: token.elements,
    staticsBasketErrorAbi: [packedErrorType],
  };
  if (!Object.hasOwn(additionsByAbi, name)) return undefined;
  const tuple = declarationTuple(statement);
  const additions = additionsByAbi[name];
  if (additions.some((item) => item === undefined))
    throw new Error("Missing reviewed ABI declaration.");
  const omit = new Set([...retired, ...additions.map(itemName)]);
  const items = [...additions, ...tuple.elements.filter((item) => !omit.has(itemName(item)))];
  return `export declare const ${name}: readonly [${items.map((item) => item.getText()).join(", ")}];`;
}

for (const prefix of ["dist/", "dist/phase-one/"]) {
  const walletPath = prefix === "dist/" ? "./basket-wallet.js" : "../basket-wallet.js";
  const gaugeExport = prefix === "dist/" ? 'export * from "./phase-one/range-gauges.js";\n' : "";
  const packedPath =
    prefix === "dist/" ? "./packed-basket-amounts.js" : "../packed-basket-amounts.js";
  const exposed = `export * from "${walletPath}";\n${gaugeExport}`;
  const packedExport = `export * from "${packedPath}";\n`;
  const packedImport = `import { packBasketAmounts } from "${packedPath}";\n`;
  for (const extension of ["js", "d.ts"]) {
    const path = prefix + "index." + extension;
    const before = installed(path)
      .replace(exposed, "")
      .replace(packedExport, "")
      .replace(packedImport, "");
    const compiled = extension === "js" ? statements(source("dist/index.js")) : sdkDeclarations;
    const existing = statements(before);
    const selected = copied.flatMap((name) => {
      const match = compiled.get(name);
      return match ? [match.getText()] : [];
    });
    const patched = updater(before, existing, (name, statement) => {
      if (replaced.has(name)) return "";
      if (name === "staticsDollarTokenAbi" && prefix === "dist/" && extension === "d.ts") {
        return "export declare const staticsDollarTokenAbi: typeof basketTokenAbi;";
      }
      return extension === "js"
        ? patchAbiRuntime(name, statement.getText(), prefix === "dist/phase-one/")
        : patchAbiTypes(name, statement);
    });
    const withClientType =
      extension === "d.ts"
        ? patched.replace(
            /^import \{ type Address[^}]+\} from "viem";/m,
            source("dist/index.d.ts").split("\n")[0]
          )
        : patched;
    const importLine = extension === "js" ? packedImport : "";
    publish(
      path,
      importLine +
        withClientType.trimEnd() +
        "\n" +
        exposed +
        packedExport +
        selected.join("\n") +
        "\n"
    );
  }
}

for (const extension of ["js", "d.ts"]) {
  const path = `dist/basket-wallet.${extension}`;
  publish(path, source(path));
}
pkg.exports["./basket-wallet"] = {
  types: "./dist/basket-wallet.d.ts",
  import: "./dist/basket-wallet.js",
};
provenance.basketWalletSource = {
  repository: "https://github.com/EqualFiLabs/statics-sdk",
  path: ".",
  commit,
};
provenance.basketWalletSourceChecksums = Object.fromEntries(
  [
    "package.json",
    "src/index.ts",
    "src/basket-wallet.ts",
    "src/basket-conversion.ts",
    "src/packed-basket-amounts.ts",
  ].map((path) => [path, hash(source(path))])
);
artifacts.set("package.json", JSON.stringify(pkg, null, 2) + "\n");
artifacts.set("provenance.json", JSON.stringify(provenance, null, 2) + "\n");
for (const [path, bytes] of artifacts) write(path, bytes);
