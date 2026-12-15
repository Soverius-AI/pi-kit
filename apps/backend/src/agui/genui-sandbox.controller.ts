import { Controller, Get, Header } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { GENUI_SANDBOX_CSP, GENUI_SANDBOX_HTML } from '@pi-kit/protocol';
import { Public } from '../app/auth.guard';

/**
 * `GET /api/genui-sandbox/frame.html`: the credential-free bootstrap page of the generated UI iframe, public and
 * never cached.
 */
@ApiTags('agui')
@Controller('genui-sandbox')
export class GenUiSandboxController {
  @Public()
  @Get('frame.html')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', GENUI_SANDBOX_CSP)
  @ApiOperation({
    summary: 'Get the generated UI sandbox bootstrap',
    description:
      'Returns a credential-free bootstrap for an opaque-origin JetBrains WebSandbox iframe; generated UI arrives from its parent through postMessage.',
  })
  @ApiProduces('text/html')
  @ApiOkResponse({
    description: 'The sandbox bootstrap document.',
    content: { 'text/html': { schema: { type: 'string' } } },
  })
  frame(): string {
    return GENUI_SANDBOX_HTML;
  }
}
