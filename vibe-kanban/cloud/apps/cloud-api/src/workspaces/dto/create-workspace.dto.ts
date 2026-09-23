import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength, NotContains } from 'class-validator';

export class CreateWorkspaceDto {
  @ApiProperty({ description: 'Shown in the console; never the local directory name unless the user says so' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  displayName: string;

  @ApiPropertyOptional({
    description: 'Digest of the Git remote, computed on the device. Never the remote URL itself.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  // Belt and braces: the field is documented as a digest, and a value containing a path separator or a scheme
  // is a sign the connector sent the raw remote by mistake.
  @NotContains('/', { message: 'remoteFingerprint must be a digest, not a URL or path' })
  remoteFingerprint?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  defaultBranch?: string;
}
