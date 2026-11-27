import { Body, Controller, HttpCode, Param, Post } from "@nestjs/common";
import { bulkApproveRequestSchema, reviewRequestSchema, type BulkApproveRequest, type ReviewRequest } from "@lomi/core";
import { ZodValidationPipe } from "../../shared/zod.pipe.js";
import { ReviewsService } from "./reviews.service.js";

@Controller()
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  /** { action: "approve", note? } | { action: "correct", value, note? } */
  @Post("values/:id/review")
  @HttpCode(201)
  review(@Param("id") id: string, @Body(new ZodValidationPipe(reviewRequestSchema)) body: ReviewRequest) {
    return this.reviews.review(id, body);
  }

  @Post("documents/:id/reviews/bulk-approve")
  @HttpCode(200)
  bulkApprove(@Param("id") id: string, @Body(new ZodValidationPipe(bulkApproveRequestSchema)) body: BulkApproveRequest) {
    return this.reviews.bulkApprove(id, body.valueIds);
  }
}
