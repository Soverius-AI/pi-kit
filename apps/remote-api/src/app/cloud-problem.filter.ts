import { Catch, HttpException, type ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { CloudProblem } from './cloud-problem';

@Catch(HttpException)
export class CloudProblemFilter extends BaseExceptionFilter {
  override catch(problem: HttpException, host: ArgumentsHost): void {
    const code = CloudProblem.codeOf(problem);
    if (!code) return super.catch(problem, host);
    const status = problem.getStatus();
    const body = problem.getResponse();
    super.catch(
      new HttpException(
        typeof body === 'string' ? { statusCode: status, message: body, code } : { ...body, code },
        status,
      ),
      host,
    );
  }
}
