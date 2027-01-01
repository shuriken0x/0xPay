/** Texts for the issue keys that shared schemas put into `issue.message`. */
export default {
  numeric: {
    invalid: "Enter a valid number",
    too_long: "The number is too long",
    too_small: "The value is too small",
    too_big: "The value is too big",
    too_precise: "Too many decimal places",
  },
  localized: {
    required: "This field is required",
    too_long: "The text is too long",
  },
} as const
