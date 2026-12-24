package dev.gaminggeek.locolourtor.command;

public final class ColourParser {

    private ColourParser() {
    }

    /**
     * Detects the format from the number of values given:
     * one is hex, three are RGB and four are CMYK.
     */
    public static String parse(String input) {
        String[] values = input.trim().split("[\\s,]+");
        return switch (values.length) {
            case 1 -> normaliseHex(values[0]);
            case 3 -> rgbToHex(
                    parseValue(values[0], 255),
                    parseValue(values[1], 255),
                    parseValue(values[2], 255));
            case 4 -> cmykToHex(
                    parseValue(values[0], 100),
                    parseValue(values[1], 100),
                    parseValue(values[2], 100),
                    parseValue(values[3], 100));
            default -> throw new IllegalArgumentException(
                    "expected a hex code, 3 RGB values or 4 CMYK values.");
        };
    }

    public static String normaliseHex(String input) {
        String stripped = input.startsWith("#") ? input.substring(1) : input;
        if (!stripped.matches("[0-9a-fA-F]{6}")) {
            throw new IllegalArgumentException("'" + input + "' is not a valid 6-character hex colour.");
        }
        return "#" + stripped.toLowerCase();
    }

    public static String rgbToHex(int r, int g, int b) {
        return String.format("#%02x%02x%02x", r, g, b);
    }

    public static String cmykToHex(int c, int m, int y, int k) {
        double kFactor = 1.0 - k / 100.0;
        int r = (int) Math.round(255 * (1.0 - c / 100.0) * kFactor);
        int g = (int) Math.round(255 * (1.0 - m / 100.0) * kFactor);
        int b = (int) Math.round(255 * (1.0 - y / 100.0) * kFactor);
        return rgbToHex(r, g, b);
    }

    private static int parseValue(String value, int max) {
        try {
            int parsed = Integer.parseInt(value);
            if (parsed >= 0 && parsed <= max) return parsed;
        } catch (NumberFormatException ignored) {
        }
        throw new IllegalArgumentException("'" + value + "' is not a number between 0 and " + max + ".");
    }
}
