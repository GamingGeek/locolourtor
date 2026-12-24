package dev.gaminggeek.locolourtor.command;

import com.mojang.brigadier.StringReader;
import com.mojang.brigadier.arguments.ArgumentType;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;

import java.util.concurrent.CompletableFuture;

/**
 * Suggests online players from the argument itself instead of using {@code suggests()}.
 * From 26.4, NeoForge only accepts Minecraft's own suggestion providers in client commands
 * and throws while joining a world if it finds any other kind.
 */
final class PlayerNameArgument implements ArgumentType<String> {

    @Override
    public String parse(StringReader reader) {
        return reader.readUnquotedString();
    }

    @Override
    public <S> CompletableFuture<Suggestions> listSuggestions(CommandContext<S> context, SuggestionsBuilder builder) {
        return LocolourtorCommand.suggestOnlinePlayers(builder);
    }
}
