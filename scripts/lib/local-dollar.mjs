import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  Q96,
  basketTokenAbi,
  buildCreateBasketTransaction,
  buildMintPeggedCall,
  buildRedeemPeggedCall,
  staticsAbi,
} from "@statics-protocol/sdk";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  keccak256,
  parseEther,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const labels = {
  core: "STATICS_DOLLAR_CORE_ADDRESS",
  diamond: "STATICS_DIAMOND_ADDRESS",
  dollar: "STATICS_DOLLAR_TOKEN_ADDRESS",
  risk: "STATICS_DOLLAR_RISK_TOKEN_ADDRESS",
  gateway: "STATICS_DOLLAR_GATEWAY_ADDRESS",
  weth: "WETH_ADDRESS",
  oracle: "STATICS_DOLLAR_ORACLE_ADDRESS",
};
const liquidityLabels = {
  poolManager: "STATICS_POOL_MANAGER_ADDRESS",
  positionManager: "STATICS_POSITION_MANAGER_ADDRESS",
  permit2: "STATICS_PERMIT2_ADDRESS",
  swapFeeHook: "STATICS_SWAP_FEE_HOOK_ADDRESS",
  liquidityManager: "STATICS_LIQUIDITY_MANAGER_ADDRESS",
  stateView: "STATICS_STATE_VIEW_ADDRESS",
};
const peggedLabels = {
  collateral: "STATICS_DOLLAR_USDG_ADDRESS",
  oracle: "STATICS_DOLLAR_USDG_ORACLE_ADDRESS",
  profileId: "STATICS_DOLLAR_USDG_PROFILE_ID",
};
const genesisLabels = {
  token: "STATICS_TOKEN_ADDRESS",
  collection: "STATICS_GENESIS_NFT_ADDRESS",
  renderer: "STATICS_GENESIS_RENDERER_ADDRESS",
  avatarSvg: "STATICS_AVATAR_SVG_ADDRESS",
};

export async function deployLocalDollar({
  protocolRoot,
  rpcUrl,
  privateKey,
  quiet = false,
  requireGenesis = true,
}) {
  if (!privateKey) {
    throw new Error("PRIVATE_KEY is required for local deployment and is never persisted.");
  }
  const client = createPublicClient({ transport: http(rpcUrl) });
  const deploymentStartBlock = (await client.getBlockNumber()) + 1n;
  const output = execFileSync(
    "forge",
    [
      "script",
      "script/dollar/DeployLocalStaticsWithLiquidity.s.sol:DeployLocalStaticsWithLiquidity",
      "--sig",
      "runLocalWithLiquidity()",
      "--broadcast",
      "--slow",
      "--rpc-url",
      rpcUrl,
    ],
    {
      cwd: protocolRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        FOUNDRY_ETH_RPC_TIMEOUT: process.env.FOUNDRY_ETH_RPC_TIMEOUT || "300",
        PRIVATE_KEY: privateKey,
      },
      maxBuffer: 20 * 1024 * 1024,
    }
  );
  if (!quiet) process.stdout.write(output);

  const contracts = {};
  for (const [name, label] of Object.entries(labels)) {
    const match = output.match(new RegExp(`${label}\\s+(0x[a-fA-F0-9]{40})`));
    if (!match) throw new Error(`Forge output did not include ${label}.`);
    contracts[name] = match[1];
  }
  const liquidityContracts = {};
  for (const [name, label] of Object.entries(liquidityLabels)) {
    const match = output.match(new RegExp(`${label}\\s+(0x[a-fA-F0-9]{40})`));
    if (!match) throw new Error(`Forge output did not include ${label}.`);
    liquidityContracts[name] = match[1];
  }
  const pegged = {};
  for (const [name, label] of Object.entries(peggedLabels)) {
    const pattern =
      name === "profileId" ? `${label}\\s+([0-9]+)` : `${label}\\s+(0x[a-fA-F0-9]{40})`;
    const match = output.match(new RegExp(pattern));
    if (!match) throw new Error(`Forge output did not include ${label}.`);
    pegged[name] = match[1];
  }
  const genesis = requireGenesis ? {} : undefined;
  if (genesis) {
    for (const [name, label] of Object.entries(genesisLabels)) {
      const match = output.match(new RegExp(`${label}\\s+(0x[a-fA-F0-9]{40})`));
      if (!match) throw new Error(`Forge output did not include ${label}.`);
      genesis[name] = match[1];
    }
  }

  const runtimeCodeHashes = {};
  for (const [name, address] of Object.entries(contracts)) {
    const code = await client.getCode({ address });
    if (!code || code === "0x") throw new Error(`${name} has no runtime code after deployment.`);
    runtimeCodeHashes[name] = keccak256(code);
  }
  const liquidityRuntimeCodeHashes = {};
  for (const [name, address] of Object.entries(liquidityContracts)) {
    const code = await client.getCode({ address });
    if (!code || code === "0x") throw new Error(`${name} has no runtime code after deployment.`);
    liquidityRuntimeCodeHashes[name] = keccak256(code);
  }
  for (const name of ["collateral", "oracle"]) {
    const code = await client.getCode({ address: pegged[name] });
    if (!code || code === "0x") throw new Error(`${name} has no runtime code after deployment.`);
    pegged[`${name}CodeHash`] = keccak256(code);
  }
  if (genesis) {
    for (const name of ["token", "collection", "renderer", "avatarSvg"]) {
      const code = await client.getCode({ address: genesis[name] });
      if (!code || code === "0x") {
        throw new Error(`${name} has no runtime code after deployment.`);
      }
      genesis[`${name}CodeHash`] = keccak256(code);
    }
  }

  const protocolCommit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: protocolRoot,
    encoding: "utf8",
  }).trim();
  return {
    chainId: await client.getChainId(),
    deploymentStartBlock,
    contracts,
    runtimeCodeHashes,
    ...(genesis && { genesis }),
    liquidity: {
      contracts: liquidityContracts,
      runtimeCodeHashes: liquidityRuntimeCodeHashes,
    },
    pegged,
    protocolCommit,
  };
}

export async function seedLocalBasket({ deployment, rpcUrl, privateKey, basket = {} }) {
  if (!privateKey) {
    throw new Error("PRIVATE_KEY is required for local fixture setup and is never persisted.");
  }
  const account = privateKeyToAccount(privateKey);
  const publicClient = createPublicClient({ transport: http(rpcUrl) });
  const walletClient = createWalletClient({ account, transport: http(rpcUrl) });
  const send = async (to, data, value = 0n) => {
    const hash = await walletClient.sendTransaction({ to, data, value });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success")
      throw new Error(`Local fixture transaction ${hash} reverted.`);
    return receipt;
  };
  const [basketId, creationFee, polActivationFee, currentBlock] = await Promise.all([
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsAbi,
      functionName: "basketCount",
    }),
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsAbi,
      functionName: "creationFee",
    }),
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsAbi,
      functionName: "protocolPolActivationFee",
    }),
    publicClient.getBlock(),
  ]);
  const assets = basket.assets ?? [deployment.contracts.dollar];
  const maxAmountsIn = assets.map(() => parseEther("10"));
  if (basket.assets === undefined) {
    const dollarAmount = maxAmountsIn[0];
    const preview = await publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsAbi,
      functionName: "previewPeggedMint",
      args: [BigInt(deployment.pegged.profileId), dollarAmount],
    });
    await send(
      deployment.pegged.collateral,
      encodeFunctionData({
        abi: basketTokenAbi,
        functionName: "approve",
        args: [deployment.contracts.diamond, preview.totalCollateralIn],
      })
    );
    await send(
      deployment.contracts.diamond,
      buildMintPeggedCall(
        BigInt(deployment.pegged.profileId),
        dollarAmount,
        preview.totalCollateralIn,
        account.address
      )
    );
  }
  for (let index = 0; index < assets.length; index += 1) {
    await send(
      assets[index],
      encodeFunctionData({
        abi: basketTokenAbi,
        functionName: "approve",
        args: [deployment.contracts.diamond, maxAmountsIn[index]],
      })
    );
  }
  const transaction = buildCreateBasketTransaction(
    {
      name: basket.name ?? "Local Dollar Reserve",
      symbol: basket.symbol ?? "lsUSD",
      assets,
      bundleAmounts: basket.bundleAmounts ?? [parseEther("1")],
      mintFeeTiers: [{ minActionShares: 0n, feeShares: parseEther("0.001") }],
      redemptionFeeTiers: [{ minActionShares: 0n, feeShares: parseEther("0.001") }],
      flashFeeBps: 5,
      originationFeeBps: 100,
      extensionFeeBps: 25,
      ltvBps: 7_500,
      recoveryPenaltyBps: 500,
      loanDuration: 30 * 24 * 60 * 60,
    },
    assets.map(() => ({
      lpFee: 3_000,
      tickSpacing: 60,
      sqrtPriceAssetPerBasketX96: Q96,
      pairedAssetAmount: parseEther("1"),
      activateManagedPol: true,
    })),
    maxAmountsIn,
    currentBlock.timestamp + 3_600n,
    creationFee,
    polActivationFee
  );
  await publicClient.call({
    account: account.address,
    to: deployment.contracts.diamond,
    data: transaction.data,
    value: transaction.value,
  });
  const hash = await walletClient.sendTransaction({
    to: deployment.contracts.diamond,
    data: transaction.data,
    value: transaction.value,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`Local basket fixture ${hash} reverted.`);
  const nextCount = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "basketCount",
  });
  if (nextCount !== basketId + 1n) {
    throw new Error("Local basket fixture did not increment the authoritative basket count.");
  }
  if (basket.assets === undefined) {
    const remainder = await publicClient.readContract({
      address: deployment.contracts.dollar,
      abi: basketTokenAbi,
      functionName: "balanceOf",
      args: [account.address],
    });
    if (remainder > 0n) {
      const preview = await publicClient.readContract({
        address: deployment.contracts.diamond,
        abi: staticsAbi,
        functionName: "previewPeggedRedemption",
        args: [BigInt(deployment.pegged.profileId), remainder],
      });
      await send(
        deployment.contracts.dollar,
        encodeFunctionData({
          abi: basketTokenAbi,
          functionName: "approve",
          args: [deployment.contracts.diamond, remainder],
        })
      );
      await send(
        deployment.contracts.diamond,
        buildRedeemPeggedCall(
          BigInt(deployment.pegged.profileId),
          remainder,
          preview.collateralOut,
          account.address
        )
      );
    }
  }
  return { basketId, hash, receipt };
}

export function writeLocalEnvironment(path, deployment, rpcUrl) {
  let current = "";
  try {
    current = readFileSync(path, "utf8");
  } catch {
    // A new ignored local environment file is expected on first use.
  }

  const values = {
    NEXT_PUBLIC_APP_ENV: "development",
    NEXT_PUBLIC_APP_NETWORK: "anvil",
    NEXT_PUBLIC_ANVIL_RPC_URL: rpcUrl,
    NEXT_PUBLIC_STATICS_CHAIN_ID: String(deployment.chainId),
    NEXT_PUBLIC_STATICS_DEPLOYMENT_START_BLOCK: String(deployment.deploymentStartBlock),
    NEXT_PUBLIC_STATICS_DIAMOND_ADDRESS: deployment.contracts.diamond,
    NEXT_PUBLIC_STATICS_DOLLAR_CORE_ADDRESS: deployment.contracts.core,
    NEXT_PUBLIC_STATICS_DOLLAR_GATEWAY_ADDRESS: deployment.contracts.gateway,
    NEXT_PUBLIC_STATICS_DOLLAR_TOKEN_ADDRESS: deployment.contracts.dollar,
    NEXT_PUBLIC_STATICS_DOLLAR_RISK_ADDRESS: deployment.contracts.risk,
    NEXT_PUBLIC_STATICS_WETH_ADDRESS: deployment.contracts.weth,
    NEXT_PUBLIC_STATICS_DOLLAR_ORACLE_ADDRESS: deployment.contracts.oracle,
    NEXT_PUBLIC_STATICS_WETH_PROFILE_ID: "1",
    NEXT_PUBLIC_STATICS_USDG_ADDRESS: deployment.pegged.collateral,
    NEXT_PUBLIC_STATICS_USDG_ORACLE_ADDRESS: deployment.pegged.oracle,
    NEXT_PUBLIC_STATICS_USDG_PROFILE_ID: deployment.pegged.profileId,
    NEXT_PUBLIC_STATICS_USDG_CODE_HASH: deployment.pegged.collateralCodeHash,
    NEXT_PUBLIC_STATICS_USDG_ORACLE_CODE_HASH: deployment.pegged.oracleCodeHash,
    NEXT_PUBLIC_STATICS_PROTOCOL_COMMIT: deployment.protocolCommit,
    NEXT_PUBLIC_STATICS_DIAMOND_CODE_HASH: deployment.runtimeCodeHashes.diamond,
    NEXT_PUBLIC_STATICS_DOLLAR_CORE_CODE_HASH: deployment.runtimeCodeHashes.core,
    NEXT_PUBLIC_STATICS_DOLLAR_GATEWAY_CODE_HASH: deployment.runtimeCodeHashes.gateway,
    NEXT_PUBLIC_STATICS_DOLLAR_TOKEN_CODE_HASH: deployment.runtimeCodeHashes.dollar,
    NEXT_PUBLIC_STATICS_DOLLAR_RISK_CODE_HASH: deployment.runtimeCodeHashes.risk,
    NEXT_PUBLIC_STATICS_WETH_CODE_HASH: deployment.runtimeCodeHashes.weth,
    NEXT_PUBLIC_STATICS_DOLLAR_ORACLE_CODE_HASH: deployment.runtimeCodeHashes.oracle,
    NEXT_PUBLIC_STATICS_TOKEN_ADDRESS: deployment.genesis.token,
    NEXT_PUBLIC_STATICS_GENESIS_NFT_ADDRESS: deployment.genesis.collection,
    NEXT_PUBLIC_STATICS_GENESIS_RENDERER_ADDRESS: deployment.genesis.renderer,
    NEXT_PUBLIC_STATICS_AVATAR_SVG_ADDRESS: deployment.genesis.avatarSvg,
    NEXT_PUBLIC_STATICS_TOKEN_CODE_HASH: deployment.genesis.tokenCodeHash,
    NEXT_PUBLIC_STATICS_GENESIS_NFT_CODE_HASH: deployment.genesis.collectionCodeHash,
    NEXT_PUBLIC_STATICS_GENESIS_RENDERER_CODE_HASH: deployment.genesis.rendererCodeHash,
    NEXT_PUBLIC_STATICS_AVATAR_SVG_CODE_HASH: deployment.genesis.avatarSvgCodeHash,
    NEXT_PUBLIC_STATICS_POOL_MANAGER_ADDRESS: deployment.liquidity.contracts.poolManager,
    NEXT_PUBLIC_STATICS_POSITION_MANAGER_ADDRESS: deployment.liquidity.contracts.positionManager,
    NEXT_PUBLIC_STATICS_PERMIT2_ADDRESS: deployment.liquidity.contracts.permit2,
    NEXT_PUBLIC_STATICS_SWAP_FEE_HOOK_ADDRESS: deployment.liquidity.contracts.swapFeeHook,
    NEXT_PUBLIC_STATICS_LIQUIDITY_MANAGER_ADDRESS: deployment.liquidity.contracts.liquidityManager,
    NEXT_PUBLIC_STATICS_STATE_VIEW_ADDRESS: deployment.liquidity.contracts.stateView,
    NEXT_PUBLIC_STATICS_POOL_MANAGER_CODE_HASH: deployment.liquidity.runtimeCodeHashes.poolManager,
    NEXT_PUBLIC_STATICS_POSITION_MANAGER_CODE_HASH:
      deployment.liquidity.runtimeCodeHashes.positionManager,
    NEXT_PUBLIC_STATICS_PERMIT2_CODE_HASH: deployment.liquidity.runtimeCodeHashes.permit2,
    NEXT_PUBLIC_STATICS_SWAP_FEE_HOOK_CODE_HASH: deployment.liquidity.runtimeCodeHashes.swapFeeHook,
    NEXT_PUBLIC_STATICS_LIQUIDITY_MANAGER_CODE_HASH:
      deployment.liquidity.runtimeCodeHashes.liquidityManager,
    NEXT_PUBLIC_STATICS_STATE_VIEW_CODE_HASH: deployment.liquidity.runtimeCodeHashes.stateView,
  };

  const lines = current ? current.trimEnd().split("\n") : [];
  for (const [name, value] of Object.entries(values)) {
    const index = lines.findIndex((line) => line.startsWith(`${name}=`));
    const next = `${name}=${value}`;
    if (index === -1) lines.push(next);
    else lines[index] = next;
  }
  writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 });
}

export function defaultProtocolRoot(siteRoot, environment = process.env) {
  const configured = environment.STATICS_PROTOCOL_REPOSITORY?.trim();
  if (!configured) {
    throw new Error("STATICS_PROTOCOL_REPOSITORY must name a clean public Statics checkout.");
  }
  return resolve(siteRoot, configured);
}
