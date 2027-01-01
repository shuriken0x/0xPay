import type { ValidationMessages } from "./index"

export default {
  numeric: {
    invalid: "Введите корректное число",
    too_long: "Слишком длинное число",
    too_small: "Значение слишком маленькое",
    too_big: "Значение слишком большое",
    too_precise: "Слишком много знаков после запятой",
  },
  localized: {
    required: "Обязательное поле",
    too_long: "Слишком длинный текст",
  },
} satisfies ValidationMessages
