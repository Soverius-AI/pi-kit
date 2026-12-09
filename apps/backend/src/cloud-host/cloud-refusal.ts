import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus } from '@nestjs/common';
import { HostRefusalCode } from '@pi-kit/remote-protocol';

export class CloudRefusal {
  static badRequest(code: HostRefusalCode, message: string): BadRequestException {
    return new BadRequestException({ statusCode: HttpStatus.BAD_REQUEST, message, error: 'Bad Request', code });
  }

  static forbidden(code: HostRefusalCode, message: string): ForbiddenException {
    return new ForbiddenException({ statusCode: HttpStatus.FORBIDDEN, message, error: 'Forbidden', code });
  }

  static conflict(code: HostRefusalCode, message: string): ConflictException {
    return new ConflictException({ statusCode: HttpStatus.CONFLICT, message, error: 'Conflict', code });
  }

  static codeOf(error: unknown): HostRefusalCode | undefined {
    if (!(error instanceof HttpException)) return undefined;
    const body = error.getResponse();
    return typeof body === 'object' && 'code' in body ? HostRefusalCode.safeParse(body.code).data : undefined;
  }
}
