import { IsString, MinLength } from "class-validator";

/**
 * Тело запроса POST /admin/users/:id/password.
 * Правила для пароля те же, что при регистрации (RegisterDto).
 */
export class SetUserPasswordDto {
  @IsString({ message: "Укажите новый пароль" })
  @MinLength(6, { message: "Пароль должен быть не короче 6 символов" })
  newPassword!: string;
}
