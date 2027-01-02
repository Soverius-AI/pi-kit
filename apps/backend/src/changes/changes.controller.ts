import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import {
  type ChangesList,
  ChangesListSchema,
  ChangesQuerySchema,
  type DiffModel,
  DiffModelSchema,
  ReviewMarkSchema,
  PutReviewCommentsSchema,
  RevertRequestSchema,
  type ReviewComment,
  ReviewCommentSchema,
  StageRequestSchema,
  type StageResult,
  StageResultSchema,
} from '@pi-kit/protocol';
import type { z } from 'zod';
import { Fails, Responds, ThreadIdParam, Remote } from '../contract';
import { ChangesService } from './changes.service';

const NO_THREAD = 'There is no such thread.';
const NOT_IDLE = 'A run holds the thread: stop it first.';

/**
 * Review mode's REST: the changed files of a thread from one of three sources, the diff model of a
 * file, the pending comment batch, and the file actions. `:file` is the URL-encoded relative path.
 */
@ApiTags('changes')
@ThreadIdParam()
@Controller('threads/:id')
export class ChangesController {
  constructor(private readonly changes: ChangesService) {}

  @Remote()
  @Get('changes')
  @ApiOperation({
    summary: 'List changed files',
    description:
      'Lists the files pi changed in the thread, or with `source=worktree` the files git reports changed in its folder, or with `source=outcome` the files of the thread outcome (`git diff base..head`).',
  })
  @Responds(ChangesListSchema)
  @Fails({ 404: NO_THREAD })
  async list(
    @Param('id') id: string,
    @Query({ schema: ChangesQuerySchema }) query: z.infer<typeof ChangesQuerySchema>,
  ): Promise<ChangesList> {
    return await this.changes.list(id, query.source, query.base);
  }

  @Remote()
  @Get('changes/:file')
  @ApiOperation({
    summary: 'Get the diff of a file',
    description: 'Returns the diff of one changed file as hunks with the lines numbered and paired for a split view.',
  })
  @ApiParam({
    name: 'file',
    description: 'The path of the file relative to the thread folder, URL-encoded.',
    schema: { type: 'string' },
  })
  @Responds(DiffModelSchema)
  @Fails({ 404: 'There is no such thread, or pi has not edited the file in it.' })
  async file(
    @Param('id') id: string,
    @Param('file') file: string,
    @Query({ schema: ChangesQuerySchema }) query: z.infer<typeof ChangesQuerySchema>,
  ): Promise<DiffModel> {
    return await this.changes.file(id, query.source, file, query.base);
  }

  /** Asks for `confirm: true`: this overwrites the file on disk. */
  @Remote()
  @Post('revert')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Revert a file',
    description:
      'Restores a file to how it was before pi edited it, or to git HEAD. The body must say `confirm: true`, because this overwrites the file on disk.',
  })
  @ApiNoContentResponse({ description: 'The file is restored.' })
  @Fails({
    404: 'There is no such thread, or pi has not edited the file in it.',
    409: NOT_IDLE + ' Or there is no earlier copy and no git to restore it from.',
  })
  async revert(
    @Param('id') id: string,
    @Body({ schema: RevertRequestSchema }) body: z.infer<typeof RevertRequestSchema>,
  ): Promise<void> {
    return await this.changes.revert(id, body.source, body.file);
  }

  @Remote()
  @Post('stage')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Stage files',
    description:
      "Stages changed files in git's index, or every changed file without `files` for the working tree, and answers with how many were staged.",
  })
  @Responds(StageResultSchema)
  @Fails({
    400: 'The thread source needs the files to stage named.',
    404: NO_THREAD,
    409: 'The folder is not a git repository.',
  })
  async stage(
    @Param('id') id: string,
    @Body({ schema: StageRequestSchema }) body: z.infer<typeof StageRequestSchema>,
  ): Promise<StageResult> {
    return await this.changes.stage(id, body.source, body.files);
  }

  @Remote()
  @Put('review-mark')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Mark an exact patch reviewed or unreviewed',
    description: 'Sets the review status for the supplied patch key in this thread.',
  })
  @ApiNoContentResponse({ description: 'Review status saved.' })
  @Fails({ 404: NO_THREAD })
  async mark(@Param('id') id: string, @Body({ schema: ReviewMarkSchema }) body: z.infer<typeof ReviewMarkSchema>) {
    await this.changes.mark(id, body.key, body.reviewed);
  }

  @Remote()
  @Get('review-comments')
  @ApiOperation({
    summary: 'List review comments',
    description: 'Lists the pending review comments of the thread, the batch that goes with the next prompt.',
  })
  @Responds(ReviewCommentSchema, { array: true })
  @Fails({ 404: NO_THREAD })
  async comments(@Param('id') id: string): Promise<ReviewComment[]> {
    return await this.changes.comments(id);
  }

  @Remote()
  @Put('review-comments')
  @ApiOperation({
    summary: 'Merge review comments',
    description:
      'Applies changes to the supplied base and returns the merged batch. Older clients without a base can add comments but cannot overwrite other clients’ edits.',
  })
  @Responds(ReviewCommentSchema, { array: true })
  @Fails({ 404: NO_THREAD, 409: 'Conflicting review changes.' })
  async putComments(
    @Param('id') id: string,
    @Body({ schema: PutReviewCommentsSchema }) body: z.infer<typeof PutReviewCommentsSchema>,
  ): Promise<ReviewComment[]> {
    return this.changes.putComments(id, body.comments, body.base);
  }
}
