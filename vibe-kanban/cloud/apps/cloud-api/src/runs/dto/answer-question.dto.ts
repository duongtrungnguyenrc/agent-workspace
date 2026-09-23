import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class AnswerQuestionDto {
  @ApiProperty({ description: 'The requestId from the input.requested event this answers' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  requestId: string;

  @ApiProperty()
  @IsString()
  @MaxLength(32_000)
  text: string;
}
