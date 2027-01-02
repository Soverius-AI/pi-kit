import { Delete, Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import {
  type EntryText,
  TurnHistoryRequestSchema,
  TurnHistorySchema,
  SideQuestionSchema,
  SideThreadSchema,
  SideAnswerSchema,
  EntryTextSchema,
  flagOn,
  LabelRequestSchema,
  type NavigateResult,
  NavigateRequestSchema,
  NavigateResultSchema,
  RawSessionTreeSchema,
  SessionTreeSchema,
  type RawSessionTree,
  type SessionTree,
  SummarizeBranchRequestSchema,
  TreeQuerySchema,
} from '@pi-kit/protocol';
import type { z } from 'zod';
import { Fails, Responds, ThreadIdParam, Remote } from '../contract';
import { TreeService } from './tree.service';

const NO_THREAD = 'There is no such thread.';
const NO_ENTRY = 'There is no such thread or entry.';
const NOT_IDLE = 'A run holds the thread: stop it first.';

/** The session graph over REST. The transcript of a branch is AG-UI, as everything conversational. */
@ApiTags('tree')
@ThreadIdParam()
@Controller('threads/:id')
export class TreeController {
  constructor(private readonly tree: TreeService) {}

  @Remote()
  @Post('turn-history')
  @ApiOperation({
    summary: 'Preview or confirm undo or redo of one turn and its recorded file changes',
    description: 'Previews the change for an idle thread and applies it only when confirmed.',
  })
  @Responds(TurnHistorySchema, { status: 201 })
  @Fails({ 404: NO_THREAD, 409: NOT_IDLE })
  history(
    @Param('id') id: string,
    @Body({ schema: TurnHistoryRequestSchema }) body: z.infer<typeof TurnHistoryRequestSchema>,
  ) {
    return this.tree.history(id, body);
  }

  @Remote()
  @Post('side-question')
  @ApiOperation({
    summary: 'Ask a separate question, optionally allowing workspace reads on a saved side thread',
    description: 'Answers outside the main conversation and saves the exchange when a conversation ID is supplied.',
  })
  @Responds(SideAnswerSchema, { status: 201 })
  @Fails({ 404: NO_THREAD, 409: 'The current model could not answer this question.' })
  side(@Param('id') id: string, @Body({ schema: SideQuestionSchema }) body: z.infer<typeof SideQuestionSchema>) {
    return this.tree.side(id, body);
  }

  @Remote()
  @Get('side-threads')
  @ApiOperation({
    summary: 'Read saved side conversations',
    description: 'Lists the side conversations for this thread, most recently updated first.',
  })
  @Responds(SideThreadSchema, { array: true })
  @Fails({ 404: NO_THREAD })
  sides(@Param('id') id: string) {
    return this.tree.sides(id);
  }

  @Remote()
  @Delete('side-threads/:conversation/:revision')
  @ApiParam({ name: 'revision', schema: { type: 'string' } })
  @ApiParam({ name: 'conversation', schema: { type: 'string' } })
  @ApiOperation({
    summary: 'Forget a saved side conversation',
    description: 'Deletes the conversation only if its revision still matches and returns the remaining conversations.',
  })
  @Responds(SideThreadSchema, { array: true })
  @Fails({ 404: NO_THREAD, 409: 'The conversation changed.' })
  forgetSide(
    @Param('id') id: string,
    @Param('conversation') conversation: string,
    @Param('revision') revision: string,
  ) {
    return this.tree.sides(id, conversation, Number(revision));
  }

  @Remote()
  @Get('tree')
  @ApiOperation({
    summary: 'Get the session tree',
    description:
      'Returns turns in display order with lanes assigned. Portable trees support selecting saved paths, editing turns and continuing after a turn. Read-only trees allow browsing only. Use raw=1 for native Pi entries.',
  })
  @Responds(SessionTreeSchema.or(RawSessionTreeSchema))
  @Fails({ 404: NO_THREAD, 409: 'Raw entries require a Pi session.' })
  get(
    @Param('id') id: string,
    @Query({ schema: TreeQuerySchema }) query: z.infer<typeof TreeQuerySchema>,
  ): Promise<SessionTree | RawSessionTree> {
    return flagOn(query.raw) ? this.tree.raw(id) : this.tree.tree(id);
  }

  @Remote()
  @Get('entries/:entryId')
  @ApiOperation({
    summary: 'Get an entry',
    description: 'Returns the role and text of one entry of the session, for "Edit and branch".',
  })
  @ApiParam({ name: 'entryId', description: 'The message or native entry id.', schema: { type: 'string' } })
  @Responds(EntryTextSchema)
  @Fails({ 404: NO_ENTRY })
  entry(@Param('id') id: string, @Param('entryId') entryId: string): Promise<EntryText> {
    return this.tree.entryText(id, entryId);
  }

  @Remote()
  @Post('navigate')
  @ApiOperation({
    summary: 'Go to an entry',
    description:
      'Selects a saved path using its last turn and the expected tree revision, or moves to a Pi entry. Only Pi can summarize the branch being left. The transcript follows the selected path.',
  })
  @Responds(NavigateResultSchema, { status: 201 })
  @Fails({ 404: NO_ENTRY, 409: NOT_IDLE })
  navigate(
    @Param('id') id: string,
    @Body({ schema: NavigateRequestSchema }) body: z.infer<typeof NavigateRequestSchema>,
  ): Promise<NavigateResult> {
    const { targetId, summarize, instructions, expectedRevision } = body;
    return this.tree.navigate(id, targetId, { summarize, instructions, expectedRevision });
  }

  /** "Summarize branch": `navigate` with a model-written summary of the branch being left, attached at the target. */
  @Remote()
  @Post('summarize-branch')
  @ApiOperation({
    summary: 'Summarize a branch',
    description:
      'Moves the leaf to an entry like `navigate`, with a model-written summary of the branch being left attached at the target.',
  })
  @Responds(NavigateResultSchema, { status: 201 })
  @Fails({ 404: NO_ENTRY, 409: NOT_IDLE })
  summarize(
    @Param('id') id: string,
    @Body({ schema: SummarizeBranchRequestSchema }) body: z.infer<typeof SummarizeBranchRequestSchema>,
  ): Promise<NavigateResult> {
    return this.tree.navigate(id, body.targetId, { summarize: true, instructions: body.instructions });
  }

  @Remote()
  @Post('label')
  @ApiOperation({
    summary: 'Label an entry',
    description: 'Sets or, with an empty label, clears the label of an entry, and answers with the tree.',
  })
  @Responds(SessionTreeSchema, { status: 201 })
  @Fails({ 404: NO_ENTRY })
  label(
    @Param('id') id: string,
    @Body({ schema: LabelRequestSchema }) body: z.infer<typeof LabelRequestSchema>,
  ): Promise<SessionTree> {
    return this.tree.label(id, body.targetId, body.label);
  }
}
