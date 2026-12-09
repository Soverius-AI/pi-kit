import { Body, Controller, HttpCode, NotFoundException, Post, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RunnerResult, RunnerWorkInput } from '@pi-kit/remote-protocol';
import type { Response } from 'express';
import { Fails, Responds } from '../contract';
import { type RunnerWork, type RunnerWorkResult, RunnerWorkService } from './runner-work.service';

@ApiTags('cloud-host')
@Controller('runner-work')
export class RunnerWorkController {
  constructor(private readonly work: RunnerWorkService) {}

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Run a runner job',
    description:
      'Runs one job in the checkout of this job-local backend and answers with its report, patch, check result and usage; closing the request cancels the job.',
  })
  @Responds(RunnerResult)
  @Fails({ 404: 'This backend is not the job-local backend of a runner.' })
  async execute(
    @Body({ schema: RunnerWorkInput }) input: RunnerWork,
    @Res({ passthrough: true }) response: Response,
  ): Promise<RunnerWorkResult> {
    const project = this.work.project;
    if (!project) throw new NotFoundException();
    const cancelled = new AbortController();
    const disconnect = () => {
      if (!response.writableFinished) cancelled.abort();
    };
    response.once('close', disconnect);
    try {
      return await this.work.execute(project, input, cancelled.signal);
    } finally {
      response.off('close', disconnect);
    }
  }
}
