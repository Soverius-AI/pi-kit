import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  NotImplementedException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { CloudErrorCode } from '@pi-kit/remote-protocol';

export class CloudProblem {
  private static readonly codes = new WeakMap<HttpException, CloudErrorCode>();

  static codeOf(problem: HttpException): CloudErrorCode | undefined {
    return CloudProblem.codes.get(problem);
  }

  static badRequest(code: CloudErrorCode, message?: string): BadRequestException {
    return CloudProblem.coded(new BadRequestException(message), code);
  }

  static unauthorized(code: CloudErrorCode, message?: string): UnauthorizedException {
    return CloudProblem.coded(new UnauthorizedException(message), code);
  }

  static forbidden(code: CloudErrorCode, message?: string): ForbiddenException {
    return CloudProblem.coded(new ForbiddenException(message), code);
  }

  static notFound(code: CloudErrorCode, message?: string): NotFoundException {
    return CloudProblem.coded(new NotFoundException(message), code);
  }

  static conflict(code: CloudErrorCode, message?: string): ConflictException {
    return CloudProblem.coded(new ConflictException(message), code);
  }

  static unprocessable(code: CloudErrorCode, message?: string): UnprocessableEntityException {
    return CloudProblem.coded(new UnprocessableEntityException(message), code);
  }

  static tooManyRequests(code: CloudErrorCode, message: string): HttpException {
    return CloudProblem.coded(new HttpException(message, HttpStatus.TOO_MANY_REQUESTS), code);
  }

  static notImplemented(code: CloudErrorCode, message?: string): NotImplementedException {
    return CloudProblem.coded(new NotImplementedException(message), code);
  }

  static unavailable(code: CloudErrorCode, message?: string): ServiceUnavailableException {
    return CloudProblem.coded(new ServiceUnavailableException(message), code);
  }

  private static coded<Problem extends HttpException>(problem: Problem, code: CloudErrorCode): Problem {
    CloudProblem.codes.set(problem, code);
    return problem;
  }
}
