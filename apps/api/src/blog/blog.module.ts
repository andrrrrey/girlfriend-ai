import { Module } from "@nestjs/common";
import { BlogController } from "./blog.controller";
import { BlogAdminController } from "./blog-admin.controller";
import { BlogService } from "./blog.service";
import { BlogCoverService } from "./blog-cover.service";
import { GenerationModule } from "../generation/generation.module";
import { PrismaService } from "../prisma.service";

@Module({
  imports: [GenerationModule],
  controllers: [BlogController, BlogAdminController],
  providers: [BlogService, BlogCoverService, PrismaService],
  exports: [BlogService],
})
export class BlogModule {}
