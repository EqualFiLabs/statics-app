# Statics deployments

Each public network is described by a reviewed manifest in this directory,
`<chainId>.json`, binding every contract address to the runtime code hash that
was deployed at it and to the recorded deployment commit. The `source` block
also names the reachable public Statics commit and canonical deployment artifact
that preserve the public provenance record without relabeling deployed bytecode.

`46630.json` records the clean-break Genesis release. It binds the unified
Statics deployment, fixed STATICS token, Genesis NFT/renderer/avatar stack,
USDG profile, and Robinhood Uniswap v4 dependencies to runtime code hashes read
from the live chain. The obsolete pre-Genesis manifest remains excluded.

## Generating one

Manifests are generated from a live deployment, then committed:

```
npm run deployment:manifest -- \
  --rpc https://rpc.testnet.chain.robinhood.com \
  --addresses /path/to/current-deployment-addresses.json \
  --commit <40-character recorded deployment commit> \
  --public-commit <40-character public Statics commit> \
  --source-repository https://github.com/EqualFiLabs/statics \
  --deployment-artifact deployment.md \
  --network "Robinhood Chain Testnet" \
  --start-block <block the diamond was deployed in> \
  --weth-profile 1 \
  --pegged-profile 2        # optional, only where USDG is deployed
```

The address input is the operator's current deployment record. The public
deployment artifact is the reviewed provenance record in the Statics repository;
it can be either `deployment.md` or a JSON record under `deployments/`. Every
runtime code hash is read from the chain. Generation also records the STATICS
token, Genesis collection, Genesis renderer, and Avatar SVG contracts. Runtime
verification checks their Diamond and renderer bindings, so a stale or
inconsistent metadata stack fails closed.

The recorded deployment commit remains the identity used by the application for
cache separation. It may predate a public repository snapshot. The public commit
and deployment artifact make that relationship explicit and reviewable.

The command writes `<chainId>.json` and rewrites `manifests.ts` to match this
directory. Commit both. Do not hand-edit either: rerun the generator so the
registry and the JSON beside it cannot fall out of step.

## Why generated and committed rather than configured

Local Anvil is configured from environment variables, which is fine for a chain
that is recreated on demand. Everything else must come from a file in the
repository, so that pointing the app at different contracts is a diff somebody
approved rather than state on a build machine.

The manifest is only half the check. `verifyDollarDeployment` re-reads every
runtime code hash from the connected chain before any transaction path is
offered, so a manifest that has drifted from the chain fails closed.

## Phase 1 manifests

Genesis and Phase 1 use separate reviewed artifacts and coexist on the selected
network. Genesis remains in `robinhood-genesis.json`; Phase 1 contracts, periphery
dependencies, and supported PoolKeys belong in a manifest registered by
`phase-one-manifests.ts`.

The Phase 1 parser checks chain and address configuration, canonical PoolKey
ordering, PoolId derivation, hook identity, and token metadata locally. Runtime
hashes, facet inventories, and fingerprints are optional provenance. Swaps and
Phase 1 actions do not repeat deployment audits or wait for unrelated reward,
gauge, or treasury reads. A configured manifest enables its declared capabilities;
unavailable basket, Dollar, and loan operations remain gated.

### Adding discovered pools

Registered pools missing from the manifest appear in the app as unreviewed. Run the command
without PoolIds to list them, then rerun with the ones to approve and commit the diff:

```
npm run deployment:add-pools -- --manifest path/to/manifest.json --indexer <indexer URL> <poolId>...
```

The entry uses the indexer's PoolKey, registration block and token metadata. Tokens already in the
manifest keep their curated metadata.

Local development may supply `NEXT_PUBLIC_STATICS_LOCAL_PHASE_ONE_MANIFEST`, but
only for chain `31337` and only when `NEXT_PUBLIC_APP_ENV=development`.

The swap card selects the Genesis canonical pair first, then the first enabled
Phase 1 pool matching the pair, then Uniswap on the selected network. Direct
Statics quote errors remain errors. Routing stays internal to the card. Liquidity,
Positions, Rewards, and Activity extend the existing screens. Liquidity recovery
uses receipts, transaction history, and indexed ownership; saved workflow records
are no longer read or written.

## Runtime publication

Public manifests may also be published as a reviewed, versioned runtime bundle using
`STATICS_RUNTIME_MANIFEST_PATH`. The app and server readers use that bundle without a Next.js
rebuild; the existing manifest checks still apply. See
[Runtime deployment manifests](../docs/runtime-deployment-manifests.md) for staging, generation,
atomic publication, failure behavior and rollback. Private deployment configuration is never
part of the public bundle.

## Phase 2 conversion

Add a market to the Phase 2 catalog after governance finalizes its verified
unseeded basket, registers the USDG market, approves the zap for that basket and
checks a buy and sell. The catalog binds the protocol commit, deployment block,
contract addresses and runtime hashes. Each market specifies the basket ID,
conversion PoolId and a reviewed route source for each direction. Supply explicit
`routes.buy` or `routes.sell`, or put the reviewed onchain preset's `routesHash`
in `presetHashes.buy` or `presetHashes.sell`. Use `pools` for direct reviewed v4
pools when a direction has neither field. Lists follow the immutable onchain
constituent order. Use `null` in `pools` for the USDG constituent itself, or an
explicit zero-hop route in `routes`.

For a committed preset, the app displays the priced paths and checks the preset
hash again before asking the wallet to approve or trade. A cleared or changed
preset requires a newly reviewed catalog entry if its hash no longer matches.
The conversion calldata commits to the preset so execution also rejects a change
after approval.

For local fork testing, provide the same manifest shape in
`NEXT_PUBLIC_STATICS_LOCAL_PHASE_TWO_MANIFEST` with the app set to development
and the network set to Anvil. The browser checks the deployed configuration and
selector routes before quoting or submitting transactions.

### USDG credit

The Loans page enables USDG credit only for a full protocol deployment with
the same chain and Diamond as the reviewed Phase 2 manifest. After deployment
verification and borrow, repay and extension smoke tests, add the optional
`creditFacet` contract identity with its address and runtime code hash. Each
credit-enabled basket needs one reviewed market entry. Borrow uses its sell
routes, and repayment and extension use its buy routes. The browser verifies
the three credit selectors, the active market, the conversion contracts and
the route preset when present.

Borrow converts the principal to USDG and records the debt in basket
constituents. Any payer can settle the entire loan in USDG, with collateral
returned to the borrower. Only the borrower can pay the extension fees before
the loan matures. Users review the exact minimum receipt or maximum spend and
the expiry before signing. Trading fees and price impact are included in the
swap estimate. Direct repayment remains available when conversion is blocked.

Ponder stores the actual quote token and settlement amount in
`loan_quote_settlement` by deployment ID and loan ID. The existing credit
events remain the source of the active loan lifecycle.
