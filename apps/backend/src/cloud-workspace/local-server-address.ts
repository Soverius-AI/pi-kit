import { BadRequestException } from '@nestjs/common';
import { CloudRefusal } from '../cloud-host/cloud-refusal';
import { localAddress } from '../pi/model-providers';
import { normalizeBaseUrl } from '../setup/detect';

export class LocalServerAddress {
  static readonly INVALID = 'Enter a server address, such as http://127.0.0.1:8080.';
  static readonly CREDENTIALS = 'Leave the user name and password out of the address.';
  static readonly NOT_LOCAL = 'Use an address on this computer or its local network.';

  static accept(input: string): string {
    const baseUrl = LocalServerAddress.normalized(input);
    const url = new URL(baseUrl);
    if (url.username || url.password)
      throw CloudRefusal.badRequest('host.local-server-credentials', LocalServerAddress.CREDENTIALS);
    if (!localAddress(baseUrl))
      throw CloudRefusal.badRequest('host.local-server-not-local', LocalServerAddress.NOT_LOCAL);
    return baseUrl;
  }

  private static normalized(input: string): string {
    try {
      return normalizeBaseUrl(input);
    } catch (error) {
      throw error instanceof Error && !(error instanceof TypeError)
        ? new BadRequestException(error.message)
        : CloudRefusal.badRequest('host.local-server-invalid', LocalServerAddress.INVALID);
    }
  }
}
