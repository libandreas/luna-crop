import java.io.File

buildscript {
    repositories {
        mavenCentral()
    }
    dependencies {
        classpath("org.commonmark:commonmark:0.22.0")
    }
}

plugins {
    id("java")
    id("org.jetbrains.intellij.platform") version "2.16.0"
}

group = "com.imagehost"
version = "26.12.2"

val localBuildRoot = System.getenv("USERPROFILE") ?: System.getProperty("user.home")
val localBuildFolder = projectDir.name.replaceFirst("ceres-assistant.com", "ceres-assistant-build")
layout.buildDirectory.set(file("$localBuildRoot/$localBuildFolder/jetbrains"))

java {
    toolchain {
        languageVersion.set(JavaLanguageVersion.of(25))
    }
}

repositories {
    mavenCentral()
    intellijPlatform {
        defaultRepositories()
    }
}

dependencies {
    implementation("com.google.code.gson:gson:2.11.0")

    intellijPlatform {
        local(providers.environmentVariable("WEBSTORM_HOME"))
        bundledPlugin("com.intellij.modules.jcef")
    }
}

val marketplaceReadme = providers.fileContents(layout.projectDirectory.file("README.md")).asText

intellijPlatform {
    pluginConfiguration {
        name = marketplaceReadme.map { markdown ->
            val title = markdown.lineSequence().firstOrNull { it.startsWith("# ") }
                ?.removePrefix("# ")?.trim().orEmpty()
            require(title.isNotBlank()) { "README.md must contain a level-one heading for the plugin name." }
            title
        }
        description = marketplaceReadme.map { markdown ->
            val document = org.commonmark.parser.Parser.builder().build().parse(markdown)
            org.commonmark.renderer.html.HtmlRenderer.builder().build().render(document)
        }
        version = project.version.toString()

        ideaVersion {
            sinceBuild = "253.29346.138"
        }
    }
}


tasks {
    withType<JavaCompile> {
        options.release.set(21)
    }

    processResources {
        includeEmptyDirs = false
        inputs.file(layout.projectDirectory.file(".vscodeignore"))
        val ignoreRules = providers.fileContents(layout.projectDirectory.file(".vscodeignore")).asText.get()
            .lineSequence()
            .map { it.trim() }
            .filter { it.isNotEmpty() && !it.startsWith("#") }
            .toList()

        from(fileTree(layout.projectDirectory) {
            exclude(".gradle/**")
        }) {
            into("webview")
            exclude("node_modules/**")
            exclude { entry ->
                // Keep directories traversable for files re-included by a later ! rule.
                if (entry.isDirectory) return@exclude false
                val sourcePath = entry.file.relativeTo(projectDir).path
                val rule = ignoreRules.lastOrNull {
                    val pattern = it.removePrefix("!").removePrefix("/")
                        .replace('/', File.separatorChar)
                    org.apache.tools.ant.types.selectors.SelectorUtils.matchPath(pattern, sourcePath, false)
                }
                rule != null && !rule.startsWith("!")
            }
        }

        doFirst {
            // Remove previously copied files that are now excluded by .vscodeignore.
            delete(layout.buildDirectory.dir("resources/main/webview"))
        }

    }
}
