/**
 * TWO REAL POOLS, recorded from Solana mainnet on 2 Dec 2026 (getAccountInfo, base64). Public chain data: the
 * founder's own launchpad, Scrip Curve, on Meteora's Dynamic Bonding Curve. The public QQQx pool went live on
 * 2 Nov 2026 15:07:24 UTC; the demonstration QQQx pool on 10 Oct 2026 04:39:16 UTC and has graduated.
 */
export const SCRIP_CONFIGS = {
  qqqxPublic: "DDKKJ3SsJ8seX1vQxY1csvejYdRESsdz64tnmpaNLJBM",
  qqqxDemonstration: "DpxeQVJF5RhG9N6WDREECJPknCc3r4XFgNaQi6AWD4fZ",
  spyxPublic: "6k6wqUuaDrWVrFat3bioguVidvkVzgjNZUms3pbM7qEu",
  tslaxPublic: "6NUQLujuDwGdeCwzf1EMWjmuCqdn9FGCx2gNAUK6iVQz",
  nvdaxPublic: "GNSNuS4boky7XVkWwaXssvRGffWXvnD2VPEksZ2Lkkj1",
} as const;

export const POOLS = {
  scripPublicQqqx: {
    address: "EqPEej85EGBPgBrRByfqEexYefru2r293ST5UR9Pp2hW",
    owner: "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN",
    data: "1eAF0WJFd1xE5fhqAAAAAAAAAAAAAAAAcRKCYkqYDAAAAAAAAAAAAGCuCgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAtXPsEHbWYcic0Jrf68ub9HDe7PbgHFGV1e/wTCAaQWTjjC/Srn2hrMhEIRTw9Db2Vmao1APCvBAFVohPz4Ni7HHP4ZjJcXuLTS8Q5ipEeicek7BdncTj1lJDFbbjbxwYZ5m1DbCdBPsrGNTNB130g7lY8NkEmL7E7w5dynB63PKJ8LQ6y1H5A4EeKmx7m8NdWZpPgwqGTZ2Dyvh7PzvYzQCAxqR+jQMAAQAAAAAAAAAAAAAAAAAAADgCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPDwe5/HjAwAAAAAAAAAAAAsp+hqAAAAAAAAAAAAAAAAAAAAAAAAAAA4AgAAAAAAAAAAAAAAAAAA5AgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAcgQAAAAAAAAAAAEAAAAAABQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==",
  },
  scripDemoQqqx: {
    address: "DxB9g2qStVTxroTPsqvUotKESGqwnYR9uy2qrvkz4bXe",
    owner: "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN",
    data: "1eAF0WJFd1x70clqAAAAAAAAAAAAAAAAPZfeOx45AwAAAAAAAAAAAGCk3AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAvpV1hBTlrhWZLW3dL56xjXDI/sFJcmM19n087gXTEjjOGH0wFGxNcBwgFnYOQysyYq/cvULGaWomayIbkWsFng+y+sBk5OLYJYp1rau1tEm9e62A2eI8A49ukFSSHlMcVznucUZ5/rcz9Sn2MzZayJtnc+fvr3BiQ7Dgn32S2EDp1IGxVZD7sLHg7Ac0kQU3pwRyG4iLkN26uvM4qnkQY3UAJa3mtQAAgYQeAAAAAAAAAAAAAAAAAPkRAAAAAAAAAAAAAAAAAAAAAAAAAAAAAN1M6xHcfAYAAAAAAAAAAAB0wclqAAAAAAABAAADAAAEAAAAAAAAAAD5EQAAAAAAAAAAAAAAAAAA6EcAAAAAAAB70clqAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAABQAAAAAAAAA/frpIV0AAABQDwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==",
  },
} as const;

/**
 * The public QQQx pool's launch, as Solana returns it (getTransaction, jsonParsed): its first signature, its time,
 * and the Dynamic Bonding Curve instruction that names the pool, whose data carries the token's name, symbol and
 * metadata link ("Nasdaqtest", "NASDAQTEST").
 */
export const PUBLIC_LAUNCH = {
  signature: "3wW2AZXg8dTa3xuokNyAWLBZYUZUXyABnom7GiaQ14TTDreutYWRYZv3idnM9iPFSNnpgqfhYwdY8kiXsyizNqfw",
  blockTime: 1793632044,
  ixData: "Agp9vo9Gyzs9ajjArr3X9JxGY4HpP459BdR19ts8bTuXskpcjuP8eSdFkzT6WsvtSvQyaBCpjEhGF1ooowqLfdXkrL1RRmQg7xGmMCMLhxfU8qiQiYqdKiXLHnicsRymvwE7w3CGP1XSq1RRXbSKVUf2dGzZLYjNZsXLLhAbeEs",
  accounts: ["DDKKJ3SsJ8seX1vQxY1csvejYdRESsdz64tnmpaNLJBM", "FhVo3mqL8PW5pH5U2CN4XE33DokiyZnUwuGpH2hmHLuM", "GKFXhctEm8VQpejF7QK8hQptQmhS4rkj1hTehrXofoH5", "8fGvRUJHnhtsygCXeNoQgP9DHx1fDHaxMJrWAY3Z4xBZ", "Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ", "EqPEej85EGBPgBrRByfqEexYefru2r293ST5UR9Pp2hW", "7yQw5N7yJPbaKMXUdFNxdmFZdw9TxxmEMG4vX5dPvLvV", "AHTjbh9CfwoptaBmQLu6uyW5RQ8sdJ9pgmmVJurnGTbi", "7tk1hWtAZ19MnkGyqiKuMieT1fDrixQJP4CE7NKJ1Dcb", "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s", "GKFXhctEm8VQpejF7QK8hQptQmhS4rkj1hTehrXofoH5", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "11111111111111111111111111111111", "8Ks12pbrD6PXxfty1hVQiE9sc289zgU1zHkvXhrSdriF", "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN", "6nenkWN8CPvKLoqZTf5CFpkGq6PcR5i7KvLcmbCS5RoE"],
} as const;
