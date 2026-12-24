plugins {
    id("gg.essential.defaults")
    id("gg.essential.multi-version")
}

fun Project.dependencyVersion(name: String, friendlyName: String = name, defaultValue: String? = null): String {
    return this.findProperty("dependency.$name.version") as? String
        ?: defaultValue
        ?: error("No $friendlyName version defined for ${platform.mcVersionStr} (${platform.loaderStr})")
}

group = "dev.gaminggeek"
version = "1.1.0"
base.archivesName = "locolourtor-${project.name}"

repositories {
    // Required: NeoForge dependencies can be resolved from within Fabric subprojects
    // due to the preprocessor plugin, so every subproject needs this.
    maven("https://maven.neoforged.net/releases")
}

// Loom only looks for LWJGL on Maven Central, which doesn't have Mojang's own builds (e.g. 3.4.1-mojang-2.15.0.3).
// We only compile against it, so use the matching stock release instead.
configurations.configureEach {
    resolutionStrategy.eachDependency {
        val version = requested.version.orEmpty()
        if (requested.group == "org.lwjgl" && "-mojang" in version) {
            useVersion(version.substringBefore("-mojang"))
        }
    }
}

dependencies {
    // Fabric API — provided via per-version gradle.properties
    val fabricApiVersion = findProperty("dependency.fabric-api.version") as? String
    if (fabricApiVersion != null && platform.isFabric) {
        modImplementation("net.fabricmc.fabric-api:fabric-api:$fabricApiVersion")
    }
}
