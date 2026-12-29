export function whatsappNumber(phone: string) {
  const digits = phone.replace(/\D/g, '').replace(/^00(?=225)/, '')
  return digits.length === 10 ? '225' + digits : digits
}
