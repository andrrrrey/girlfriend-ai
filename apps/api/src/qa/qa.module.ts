import { Module } from "@nestjs/common";
import { QaController } from "./qa.controller";
import { PrismaService } from "../prisma.service";

@Module({
  controllers: [QaController],
  providers: [PrismaService],
})
export class QaModule {}
