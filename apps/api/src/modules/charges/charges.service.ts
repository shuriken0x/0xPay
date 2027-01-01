import { Injectable } from "@nestjs/common"
import { ErrorCode, serializeCharge } from "@share"
import { charges, chargeWallets } from "@share/db/schema"
import { ChargeType } from "@share/entities"
import type { ChargeResponse, CreateChargeInput } from "@share/schemas"
import { eq } from "drizzle-orm"
import crypto from "node:crypto"
import { APIException } from "../../common/api"
import { DatabaseService } from "../../db/database.service"
import { DbHelpers } from "../../db/db-helpers"
import { AddressAllocatorService } from "../chains/chains.module"
import type { AuthenticatedProject } from "../projects"

function generateMemo(): bigint {
  // Fits within 32-bit unsigned Ripple destination tags while staying unique in PostgreSQL bigint
  return BigInt(crypto.randomInt(100_000_000, 2_147_483_647))
}

@Injectable()
export class ChargesService {
  constructor(
    protected readonly database: DatabaseService,
    protected readonly addressAllocator: AddressAllocatorService,
  ) {}

  async create(input: CreateChargeInput, project: AuthenticatedProject): Promise<ChargeResponse> {
    const chargeId = crypto.randomUUID()

    let charge: typeof charges.$inferSelect | undefined
    for (let attempt = 0; attempt < 5; attempt++) {
      const memo = generateMemo()
      try {
        charge = await this.database.db.transaction(async (tx) => {
          const [insertedCharge] = await tx
            .insert(charges)
            .values({
              id: chargeId,
              type: ChargeType.Charge,
              reference: input.reference ?? null,
              memo,
              projectId: project.id,
              userId: project.userId,
              special: false,
            })
            .returning()

          const walletRows: Array<typeof chargeWallets.$inferInsert> = []
          for (const [index, blockchain] of input.blockchains.entries()) {
            const allocated = await this.addressAllocator.allocate({
              blockchain,
              chargeId: insertedCharge.id,
              derivationIndex: index,
              memo: insertedCharge.memo,
            })
            walletRows.push({
              chargeId: insertedCharge.id,
              blockchain,
              address: allocated.address,
              derivationIndex: allocated.derivationIndex,
              active: true,
              broken: false,
            })
          }

          await tx.insert(chargeWallets).values(walletRows)
          return insertedCharge
        })
        break
      } catch (error) {
        if (DbHelpers.isUniqueError(error) && attempt < 4) {
          continue
        }
        throw error
      }
    }

    if (!charge) {
      throw new APIException(ErrorCode.INTERNAL_SERVER_ERROR, "Failed to allocate unique charge memo")
    }

    const wallets = await this.database.db
      .select({ blockchain: chargeWallets.blockchain, address: chargeWallets.address })
      .from(chargeWallets)
      .where(eq(chargeWallets.chargeId, charge.id))

    return serializeCharge({ charge, wallets })
  }

  async retrieve(id: string, project: AuthenticatedProject): Promise<ChargeResponse> {
    const [charge] = await this.database.db.select().from(charges).where(eq(charges.id, id)).limit(1)

    if (!charge || charge.type !== ChargeType.Charge) {
      throw new APIException(ErrorCode.BUSINESS_ERROR, {
        statusCode: 404,
        detail: "Charge not found",
      })
    }

    if (charge.projectId !== project.id) {
      throw new APIException(ErrorCode.ACCESS_DENIED, "Access denied")
    }

    const wallets = await this.database.db
      .select({ blockchain: chargeWallets.blockchain, address: chargeWallets.address })
      .from(chargeWallets)
      .where(eq(chargeWallets.chargeId, charge.id))

    return serializeCharge({ charge, wallets })
  }
}
