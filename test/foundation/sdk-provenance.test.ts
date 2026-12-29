import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decodeFunctionData, getAbiItem, toFunctionSelector } from "viem";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  staticsAbi as rootAbi,
  staticsBasketErrorAbi as rootBasketErrors,
  buildMintCall,
  buildRedeemCall,
  buildRedeemImpairedCall,
  basketTokenAbi as rootTokenAbi,
  type LoanSnapshot,
  type PositionPortfolioCounts,
} from "@statics-protocol/sdk";
import {
  staticsAbi as phaseOneAbi,
  staticsBasketErrorAbi as phaseOneBasketErrors,
  basketTokenAbi as phaseOneTokenAbi,
  type LoanSnapshot as PhaseOneLoan,
  type PositionPortfolioCounts as PhaseOneCounts,
} from "@statics-protocol/sdk/phase-one";
import {
  buildExtendCall,
  staticsBasketHolderRewardsAbi,
  staticsBasketWalletTokenAbi,
  staticsPositionPortfolioAbi,
  staticsWalletCreditAbi,
} from "@statics-protocol/sdk/basket-wallet";

const root = resolve(import.meta.dirname, "../..");

describe("vendored Statics SDK", () => {
  it("pins a protocol commit and verifies every copied artifact", () => {
    const provenance = JSON.parse(
      readFileSync(resolve(root, "vendor/statics-sdk/provenance.json"), "utf8")
    ) as {
      protocolCommit: string;
      source: { repository: string; path: string; commit: string };
      extensionSource?: { repository: string; path: string; commit: string };
      batchRewardsSource?: { repository: string; path: string; commit: string };
      batchRewardsSourceChecksums?: Record<string, string>;
      rewardSelectionTimingSource?: { repository: string; path: string; commit: string };
      rewardSelectionTimingSourceChecksums?: Record<string, string>;
      positionStatementSource?: { repository: string; path: string; commit: string };
      positionStatementProtocolCommit?: string;
      positionStatementLegacyArtifactsCommit?: string;
      positionStatementSourceChecksums?: Record<string, string>;
      sdkTreeState: "clean" | "dirty";
      sourceChecksums: Record<string, string>;
      extensionSourceChecksums?: Record<string, string>;
      checksums: Record<string, string>;
      basketConversionSource: { repository: string; path: string; commit: string };
      basketConversionSourceChecksums: Record<string, string>;
      basketWalletSource: { repository: string; path: string; commit: string };
      basketWalletSourceChecksums: Record<string, string>;
    };
    expect(provenance.protocolCommit).toMatch(/^[a-f0-9]{40}$/);
    expect(provenance.positionStatementProtocolCommit).toMatch(/^[a-f0-9]{40}$/);
    expect(provenance.positionStatementLegacyArtifactsCommit).toMatch(/^[a-f0-9]{40}$/);
    expect(provenance.positionStatementSource).toEqual({
      repository: "https://github.com/EqualFiLabs/statics-sdk",
      path: ".",
      commit: "543052f8805ddcce6cb77430e1a654f16b0adeef",
    });
    expect(Object.keys(provenance.positionStatementSourceChecksums ?? {}).sort()).toEqual([
      "package.json",
      "src/gauge-incentives.ts",
      "src/index.ts",
      "src/range-gauges.ts",
    ]);
    expect(provenance.basketWalletSource).toEqual({
      repository: "https://github.com/EqualFiLabs/statics-sdk",
      path: ".",
      commit: "2b4b88c6a1a8a4341a38f40d958c327d18da381b",
    });
    expect(provenance.basketConversionSource).toEqual(provenance.basketWalletSource);
    expect(Object.keys(provenance.basketConversionSourceChecksums).sort()).toEqual([
      "src/basket-conversion-shared.ts",
      "src/basket-conversion.ts",
      "src/basket-credit-conversion.ts",
      "src/generated/robinhoodChain.ts",
      "src/packed-basket-amounts.ts",
    ]);
    expect(provenance.basketConversionSourceChecksums["src/packed-basket-amounts.ts"]).toBe(
      provenance.basketWalletSourceChecksums["src/packed-basket-amounts.ts"]
    );
    expect(Object.keys(provenance.basketWalletSourceChecksums).sort()).toEqual([
      "package.json",
      "src/basket-conversion.ts",
      "src/basket-wallet.ts",
      "src/index.ts",
      "src/packed-basket-amounts.ts",
    ]);
    expect(provenance.source).toEqual({
      repository: "https://github.com/EqualFiLabs/statics-sdk",
      path: ".",
      commit: expect.stringMatching(/^[a-f0-9]{40}$/),
    });
    expect(provenance.extensionSource).toEqual({
      repository: "https://github.com/EqualFiLabs/statics-sdk",
      path: ".",
      commit: expect.stringMatching(/^[a-f0-9]{40}$/),
    });
    expect(["clean", "dirty"]).toContain(provenance.sdkTreeState);
    expect(provenance.batchRewardsSource).toEqual({
      repository: "https://github.com/EqualFiLabs/statics-sdk",
      path: ".",
      commit: "672e26cb7a28f651740d5a9f6ff0951edf219f81",
    });
    expect(Object.keys(provenance.batchRewardsSourceChecksums ?? {}).sort()).toEqual([
      "package.json",
      "src/batch-rewards.ts",
    ]);
    expect(provenance.rewardSelectionTimingSource).toEqual({
      repository: "https://github.com/EqualFiLabs/statics-sdk",
      path: ".",
      commit: "498af5f864bbc8bbc9e5a65e68a182bf3b123898",
    });
    expect(Object.keys(provenance.rewardSelectionTimingSourceChecksums ?? {}).sort()).toEqual([
      "package.json",
      "src/position-market.ts",
    ]);
    expect(Object.keys(provenance.sourceChecksums).sort()).toEqual([
      "package.json",
      "src/index.ts",
    ]);
    expect(Object.keys(provenance.extensionSourceChecksums ?? {}).sort()).toEqual([
      "package.json",
      "src/genesis-credit.ts",
    ]);
    for (const expected of Object.values(provenance.sourceChecksums)) {
      expect(expected).toMatch(/^[a-f0-9]{64}$/);
    }
    for (const expected of Object.values(provenance.extensionSourceChecksums ?? {})) {
      expect(expected).toMatch(/^[a-f0-9]{64}$/);
    }
    for (const [file, expected] of Object.entries(provenance.checksums)) {
      const actual = createHash("sha256")
        .update(readFileSync(resolve(root, "vendor/statics-sdk", file)))
        .digest("hex");
      expect(actual, file).toBe(expected);
    }
  });

  it("keeps governance revenue bindings compatible across root and Phase 1", () => {
    for (const name of [
      "nonSwapStakerShareBps",
      "setNonSwapStakerShareBps",
      "InvalidNonSwapStakerShareBps",
      "NonSwapStakerShareBpsSet",
    ]) {
      const expected = phaseOneAbi.find((item) => "name" in item && item.name === name);
      expect(expected, name).toBeDefined();
      expect(rootAbi.filter((item) => "name" in item && item.name === name)).toEqual([expected]);
    }
  });

  it("exposes exact wallet fragments once in both aggregate ABIs", () => {
    for (const abi of [rootAbi, phaseOneAbi]) {
      for (const entry of [
        ...staticsWalletCreditAbi,
        ...staticsBasketHolderRewardsAbi,
        ...staticsPositionPortfolioAbi,
      ]) {
        expect(
          abi.filter(
            (item) => "name" in item && item.name === entry.name && item.type === entry.type
          ),
          entry.name
        ).toEqual([entry]);
      }
      for (const obsolete of [
        "depositBasketCollateral",
        "getBasketRewards",
        "basketIdsOfPosition",
        "loanIdsOfPosition",
        "borrowAndStakeLiquidity",
        "claimBasketHolderReward",
        "InvalidExtensionInputLength",
      ]) {
        expect(
          abi.some((item) => "name" in item && item.name === obsolete),
          obsolete
        ).toBe(false);
      }
      expect(
        abi.filter((item) => "name" in item && item.name === "basketCreationConfigurationHash")
      ).toEqual([expect.objectContaining({ stateMutability: "view" })]);
    }
    for (const abi of [rootTokenAbi, phaseOneTokenAbi]) {
      for (const entry of staticsBasketWalletTokenAbi) {
        expect(
          abi.filter((item) => item.name === entry.name),
          entry.name
        ).toEqual([entry]);
      }
    }
    expectTypeOf<LoanSnapshot>().toEqualTypeOf<PhaseOneLoan>();
    expectTypeOf<LoanSnapshot>().toHaveProperty("borrower");
    expectTypeOf<keyof LoanSnapshot>().exclude<"positionId">().toEqualTypeOf<keyof LoanSnapshot>();
    expectTypeOf<PositionPortfolioCounts>().toEqualTypeOf<PhaseOneCounts>();
    expectTypeOf<keyof PositionPortfolioCounts>().toEqualTypeOf<
      "globalRewardAssetCount" | "riskSeriesCount" | "morphoMarketCount"
    >();
  });

  it("adds the packed input error while retaining existing basket error surface differences", () => {
    for (const abi of [rootBasketErrors, phaseOneBasketErrors]) {
      expect(getAbiItem({ abi, name: "InvalidPackedAmounts" })).toEqual({
        name: "InvalidPackedAmounts",
        type: "error",
        inputs: [],
      });
    }
    expect(phaseOneBasketErrors).toContainEqual(
      expect.objectContaining({ name: "InvalidPoolLaunchTickSpacing" })
    );
    expect(rootBasketErrors).not.toContainEqual(
      expect.objectContaining({ name: "InvalidPoolLaunchTickSpacing" })
    );
  });

  it("uses the reviewed selectors and preserves ordered packed amounts across basket and loan builders", () => {
    const receiver = "0x0000000000000000000000000000000000000001";
    const amounts = [0n, 256n, 1n];
    const packed = "0x02000001000001";
    for (const [name, selector, build] of [
      ["mint", "0x5ca5933a", buildMintCall],
      ["redeem", "0x32bc3464", buildRedeemCall],
      ["redeemImpaired", "0x73e11373", buildRedeemImpairedCall],
    ] as const) {
      const data = build(7n, 11n, receiver, amounts);
      expect(data.slice(0, 10)).toBe(selector);
      for (const abi of [rootAbi, phaseOneAbi]) {
        expect(toFunctionSelector(getAbiItem({ abi, name }))).toBe(selector);
        expect(decodeFunctionData({ abi, data })).toEqual({
          functionName: name,
          args: [7n, 11n, receiver, packed],
        });
      }
    }
    const extension = buildExtendCall(7n, amounts);
    expect(extension.slice(0, 10)).toBe("0x406c62bc");
    expect(decodeFunctionData({ abi: staticsWalletCreditAbi, data: extension })).toEqual({
      functionName: "extend",
      args: [7n, packed],
    });
    const mint = buildMintCall(1n, 1n, receiver, Array<bigint>(16).fill(10n ** 18n));
    expect((mint.length - 2) / 2).toBe(324);
  });

  it("installs from the repository-local vendor package", () => {
    const packageJson = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(packageJson.dependencies["@statics-protocol/sdk"]).toBe("file:vendor/statics-sdk");
  });
});
